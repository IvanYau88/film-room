import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { acceptProblem, findPlayer } from "./find";
import type { Box, TrackEnds, TrackLabel } from "./labels";
import { DEFAULT_LINKS, linkContext, linkLogLikelihood, overlap, queryFor, queryPosterior, suggestLabels } from "./links";

// Property tests for bugs fixed in the name suggestions and "Find all" (the link model): each states the rule the
// fix set, for any film and any names.

const ASPECT = 16 / 9;
const box = (cx: number, h = 0.1): Box => [cx - h / 3 / ASPECT, 0.5 - h / 2, h / 3 / ASPECT, h];
/** A box `h` tall with its centre at (cx, cy). */
const boxAt = (cx: number, cy: number, h = 0.1): Box => [cx - h / 6, cy - h / 2, h / 3, h];

/** How three players look; every track looks like one of them, give or take. */
const LOOKS = [
  [1, 0, 0, 2],
  [-5, 6, 1, -2],
  [4, -4, 5, 0],
];
const PLAYERS = ["p1", "p2", "p3"];

const film = fc
  .array(
    fc.record({
      // Quarter seconds, so tracks often start as another ends, or a beat before.
      first: fc.integer({ min: 0, max: 240 }),
      len: fc.integer({ min: 2, max: 80 }),
      cx: fc.double({ min: 0.1, max: 0.9, noNaN: true }),
      who: fc.integer({ min: 0, max: 2 }),
      off: fc.double({ min: -0.3, max: 0.3, noNaN: true }),
      /** How the coach named it: not at all, the whole track, or only up to or from a moment in it. */
      named: fc.constantFrom("no", "no", "whole", "until", "from"),
      at: fc.double({ min: 0.2, max: 0.8, noNaN: true }),
    }),
    { minLength: 2, maxLength: 10 },
  )
  .map((list) => {
    const tracks = list.map((t, k): TrackEnds => ({
      trackId: k + 1,
      firstT: t.first / 4,
      lastT: (t.first + t.len) / 4,
      firstBox: box(t.cx),
      lastBox: box(t.cx),
      lastVel: null,
      team: null,
      look: LOOKS[t.who]!.map((x, i) => x + (i % 2 ? t.off : -t.off)),
    }));
    const labels = list.flatMap((t, k): TrackLabel[] => {
      if (t.named === "no") return [];
      const { trackId, firstT, lastT } = tracks[k]!;
      const mid = firstT + (lastT - firstT) * t.at;
      const range = t.named === "whole" ? [firstT, lastT] : t.named === "until" ? [firstT, mid] : [mid, lastT];
      return [{ id: `l${trackId}`, trackId, playerId: PLAYERS[t.who]!, startT: range[0]!, endT: range[1]! }];
    });
    return { tracks, labels };
  });

const cuts = fc.uniqueArray(fc.integer({ min: 1, max: 79 }), { maxLength: 3 });

describe("Find all", () => {
  // fd6e210: a player named anywhere along a track is busy for all of it. With a 3 s window "Find all" offered
  // whole tracks that ran into the player's other name later on, and accepting them failed.
  it("never offers a track that is on screen with one of the player's names, past the hand-off slack at its start", () => {
    fc.assert(
      fc.property(film, cuts, fc.constantFrom(...PLAYERS), ({ tracks, labels }, sceneCuts, playerId) => {
        const { candidates } = findPlayer(playerId, tracks, labels, sceneCuts, ASPECT);
        const named = new Set(labels.map((l) => l.trackId));
        for (const c of candidates) {
          expect(named.has(c.trackId)).toBe(false);
          for (const l of labels) {
            if (l.playerId !== playerId) continue;
            expect(l.startT <= c.lastT && c.firstT + DEFAULT_LINKS.busySlackSec <= l.endT).toBe(false);
          }
        }
        // Rows that can be accepted together are never on screen together.
        const accept = candidates.filter((c) => c.conflictsWith === null);
        for (const [i, a] of accept.entries()) for (const b of accept.slice(i + 1)) expect(a.firstT <= b.lastT && b.firstT <= a.lastT).toBe(false);
      }),
    );
  });

  // Found by this property, not fixed here: the hand-off slack lets a track that starts up to half a second
  // before the player's name ends elsewhere into the list, and accepting it is refused ("on screen at the same
  // time"), the failure fd6e210 fixed for longer overlaps. Shrunk counterexample: track 1 (0 to 0.5 s) named p1,
  // track 2 (0.25 to 0.75 s) unnamed with the same look; Find all of p1 lists track 2. Flip to `it` once every
  // listed row can be accepted.
  it.fails("offers only rows the coach can accept", () => {
    const look = LOOKS[0]!;
    const example = {
      tracks: [
        { trackId: 1, firstT: 0, lastT: 0.5, firstBox: box(0.5), lastBox: box(0.5), lastVel: null, team: null, look },
        { trackId: 2, firstT: 0.25, lastT: 0.75, firstBox: box(0.5), lastBox: box(0.5), lastVel: null, team: null, look },
      ] as TrackEnds[],
      labels: [{ id: "l1", trackId: 1, playerId: "p1", startT: 0, endT: 0.5 }],
    };
    fc.assert(
      fc.property(film, cuts, fc.constantFrom(...PLAYERS), ({ tracks, labels }, sceneCuts, playerId) => {
        const { candidates } = findPlayer(playerId, tracks, labels, sceneCuts, ASPECT);
        const byId = new Map(tracks.map((t) => [t.trackId, t]));
        const accept = candidates.filter((c) => c.conflictsWith === null).map((c) => byId.get(c.trackId)!);
        expect(acceptProblem(playerId, accept, labels)).toBeNull();
      }),
      { examples: [[example, [], "p1"]] },
    );
  });
});

describe("accepting Find all rows", () => {
  const pick = fc.record({ accept: fc.subarray([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), playerId: fc.constantFrom(...PLAYERS) });
  const together = (a: { firstT: number; lastT: number }, b: { startT: number; endT: number }) => a.firstT <= b.endT && b.startT <= a.lastT;

  // 28d84ca (review, "Fix Find all clash checks"): accepted rows are named whole, so they are refused when they
  // would rename someone else's track or put the player on two boxes at once, with each other or with the
  // player's names elsewhere; anything else goes through.
  it("are refused exactly when naming them would rename someone or put the player in two places", () => {
    fc.assert(
      fc.property(film, pick, ({ tracks, labels }, { accept, playerId }) => {
        const rows = tracks.filter((t) => accept.includes(t.trackId));
        const renames = rows.some((t) => labels.some((l) => l.trackId === t.trackId && l.playerId !== playerId));
        const twice =
          rows.some((a, i) => rows.slice(i + 1).some((b) => together(a, { startT: b.firstT, endT: b.lastT }))) ||
          rows.some((t) => labels.some((l) => l.playerId === playerId && l.trackId !== t.trackId && together(t, l)));
        expect(acceptProblem(playerId, rows, labels) !== null).toBe(renames || twice);
      }),
    );
  });
});

describe("name suggestions", () => {
  // fd6e210: a player named anywhere along a track is busy for all of it, for suggestions as for Find all. With
  // it, the link model's own rules (4f3e24b): tracks on screen together compete for a player, so two of them are
  // never both sure of one, and a player turned down for the track is never offered.
  it("never offer one player for sure on two tracks on screen together, a busy player, or one the coach turned down", () => {
    const turnedDown = fc.array(fc.tuple(fc.constantFrom(...PLAYERS), fc.integer({ min: 1, max: 10 })), { maxLength: 4 });
    fc.assert(
      fc.property(film, cuts, turnedDown, ({ tracks, labels }, sceneCuts, no) => {
        const rejected = new Map<string, Set<number>>();
        for (const [playerId, trackId] of no) rejected.set(playerId, (rejected.get(playerId) ?? new Set()).add(trackId));
        const suggestions = suggestLabels(tracks, labels, sceneCuts, ASPECT, DEFAULT_LINKS, rejected);
        const byId = new Map(tracks.map((t) => [t.trackId, t]));
        for (const [trackId, s] of suggestions) {
          const t = byId.get(trackId)!;
          expect(labels.some((l) => l.trackId === trackId && l.startT <= t.firstT && t.firstT <= l.endT)).toBe(false);
          for (const option of [s, ...(s.alternative ? [s.alternative] : [])]) {
            expect(rejected.get(option.playerId)?.has(trackId) ?? false).toBe(false);
            for (const l of labels) {
              if (l.playerId !== option.playerId || l.trackId === trackId) continue;
              expect(l.startT <= t.lastT && t.firstT + DEFAULT_LINKS.busySlackSec <= l.endT).toBe(false);
            }
          }
          for (const [otherId, o] of suggestions) {
            if (otherId <= trackId || s.alternative || o.alternative || !overlap(t, byId.get(otherId)!)) continue;
            expect(o.playerId).not.toBe(s.playerId);
          }
        }
      }),
    );
  });
});


describe("name suggestions in a crowd too big to weigh together", () => {
  // 4f3e24b (review, "Give over-budget link clusters no suggestion instead of guessing"): past the search
  // budget each track was weighed on its own, so two tracks on screen together could both be sure of one player.
  it("never offer one player for sure on two tracks on screen together", () => {
    const spot = fc.tuple(fc.double({ min: 0.3, max: 0.7, noNaN: true }), fc.double({ min: 0.4, max: 0.6, noNaN: true }));
    const crowd = fc.record({
      // Our players vanish together around one spot; more tracks come back there than can be weighed jointly.
      gone: fc.array(spot, { minLength: 6, maxLength: 9 }),
      back: fc.array(fc.oneof(spot.map((at) => ({ at })), fc.nat().map((on) => ({ on }))), { minLength: 9, maxLength: 12 }),
      gap: fc.double({ min: 0.2, max: 3, noNaN: true }),
    });
    fc.assert(
      fc.property(crowd, ({ gone, back, gap }) => {
        const players = gone.map(([cx, cy], k): TrackEnds => ({ trackId: k + 1, firstT: 0, lastT: 10, firstBox: boxAt(cx, cy), lastBox: boxAt(cx, cy), lastVel: [0, 0], team: null }));
        const labels = players.map((t, k): TrackLabel => ({ id: `l${k}`, trackId: t.trackId, playerId: `p${k}`, startT: 0, endT: 10 }));
        const returning = back.map((b, k): TrackEnds => {
          const [cx, cy] = "on" in b ? gone[b.on % gone.length]! : b.at;
          return { trackId: 100 + k, firstT: 10 + gap, lastT: 40, firstBox: boxAt(cx, cy), lastBox: boxAt(cx, cy), lastVel: null, team: null };
        });
        const suggestions = suggestLabels([...players, ...returning], labels, [], ASPECT);
        const sure = [...suggestions].filter(([, s]) => !s.alternative);
        for (const [i, [a, s]] of sure.entries()) for (const [b, o] of sure.slice(i + 1)) if (a !== b) expect(o.playerId).not.toBe(s.playerId);
      }),
      { numRuns: 60 },
    );
  });
});

describe("how likely a new track is to continue one that ended", () => {
  const at = fc.double({ min: 0.35, max: 0.65, noNaN: true });
  const step = fc.double({ min: -0.08, max: 0.08, noNaN: true });
  const height = fc.double({ min: 0.04, max: 0.15, noNaN: true });
  const velocity = fc.option(fc.tuple(fc.double({ min: -0.3, max: 0.3, noNaN: true }), fc.double({ min: -0.3, max: 0.3, noNaN: true })), { nil: null });
  const ends = (trackId: number, firstT: number, lastT: number, b: Box, more: Partial<TrackEnds> = {}): TrackEnds => ({ trackId, firstT, lastT, firstBox: b, lastBox: b, team: null, ...more });
  const close = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a));

  // 4f3e24b: distances compared normalized x and y directly, so a step across a wide frame counted for less
  // than the same step down it. A miss of one length from where the player was heading reads the same in any
  // direction, on a frame of any shape.
  it("is the same for a miss of one length in any direction", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(16 / 9, 4 / 3, 1, 9 / 16, 2.4),
        fc.record({ x: at, y: at, h: height, vel: velocity, gap: fc.double({ min: 0.1, max: 6, noNaN: true }), miss: fc.integer({ min: 1, max: 80 }).map((n) => n / 1000) }),
        // Whole degrees: doubles crowd at the ends of their range, where every direction is the same one.
        fc.integer({ min: 1, max: 359 }).map((deg) => (deg * Math.PI) / 180),
        (aspect, { x, y, h, vel, gap, miss }, heading) => {
          const a = ends(1, 0, 5, boxAt(x, y, h), { lastVel: vel });
          // Off where A was heading, so its speed and reach weigh the same in every direction.
          const reach = DEFAULT_LINKS.tau * (1 - Math.exp(-gap / DEFAULT_LINKS.tau));
          const [hx, hy] = vel ? [x + vel[0] * reach, y + vel[1] * reach] : [x, y];
          const b = (theta: number) => ends(2, 5 + gap, 9, boxAt(hx + (Math.cos(theta) * miss) / aspect, hy + Math.sin(theta) * miss, h));
          expect(close(linkLogLikelihood(a, b(heading), aspect), linkLogLikelihood(a, b(0), aspect))).toBe(true);
        },
      ),
    );
  });

  // 2a1c17c: during a pan the frame moves a player height or more a second under a standing player, and a
  // break was judged by where the two boxes were in the frame. With the drone's motion recorded, a pan changes
  // nothing; across a cut the motion is unknown and the frame is used.
  it("is the same whatever the drone panned between the two, within one shot", () => {
    const pan = fc.tuple(fc.double({ min: -0.1, max: 0.1, noNaN: true }), fc.double({ min: -0.08, max: 0.08, noNaN: true }));
    const translate = ([dx, dy]: [number, number]) => [1, 0, dx, 0, 1, dy, 0, 0, 1];
    fc.assert(
      fc.property(
        fc.record({ x: at, y: at, h: height, grow: fc.double({ min: 0.8, max: 1.25, noNaN: true }), vel: velocity, drift: velocity, gap: fc.double({ min: 0.1, max: 6, noNaN: true }), moved: fc.tuple(step, step) }),
        pan,
        pan,
        fc.boolean(),
        ({ x, y, h, grow, vel, drift, gap, moved }, atEnd, atStart, sameShot) => {
          const still = linkLogLikelihood(ends(1, 0, 5, boxAt(x, y, h), { lastVel: vel }), ends(2, 5 + gap, 9, boxAt(x + moved[0], y + moved[1], h * grow)), ASPECT);
          // The same ground, filmed while the drone panned: each end's pan is from the shot's first frame.
          const shifted = boxAt(x + moved[0] - atEnd[0] + atStart[0], y + moved[1] - atEnd[1] + atStart[1], h * grow);
          const filmedVel = vel && drift ? ([vel[0] + drift[0], vel[1] + drift[1]] as [number, number]) : vel;
          const a = ends(1, 0, 5, boxAt(x, y, h), { lastVel: filmedVel, lastVelSteady: vel, firstShot: 0, lastShot: 0, firstCam: translate(atEnd), lastCam: translate(atEnd) });
          const b = ends(2, 5 + gap, 9, shifted, { firstShot: sameShot ? 0 : 1, lastShot: sameShot ? 0 : 1, firstCam: translate(atStart), lastCam: translate(atStart) });
          const got = linkLogLikelihood(a, b, ASPECT);
          if (sameShot) expect(close(got, still)).toBe(true);
          else expect(close(got, linkLogLikelihood({ ...a, lastCam: undefined, firstCam: undefined }, { ...b, firstCam: undefined, lastCam: undefined }, ASPECT))).toBe(true);
        },
      ),
    );
  });
});

describe("name suggestions beside a crowd that looks faintly like the players", () => {
  // 28d84ca (review, "Fix Find all clash checks and look-only cluster chaining"): a faint look-only option
  // joined a track to every track that might be the same player, chaining a crowd on screen with a stack into
  // one group too big to weigh jointly, and the stack lost the names only weighing it jointly gives. Such a
  // crowd changes nobody else's.
  it("are the same with or without the crowd", () => {
    const CUT = 25;
    const spot = fc.tuple(fc.double({ min: 0.3, max: 0.7, noNaN: true }), fc.double({ min: 0.3, max: 0.7, noNaN: true }));
    const scene = fc.record({
      gone: fc.array(fc.record({ at: spot, vel: fc.tuple(fc.double({ min: -0.2, max: 0.2, noNaN: true }), fc.double({ min: -0.2, max: 0.2, noNaN: true })), look: fc.integer({ min: 0, max: 2 }) }), { minLength: 2, maxLength: 4 }),
      back: fc.array(fc.record({ near: fc.nat(), off: fc.tuple(fc.double({ min: -0.05, max: 0.05, noNaN: true }), fc.double({ min: -0.05, max: 0.05, noNaN: true })), after: fc.double({ min: 0.2, max: 2, noNaN: true }), look: fc.integer({ min: 0, max: 2 }) }), { minLength: 1, maxLength: 4 }),
      // After a cut, so nobody in the crowd has a player who just vanished nearby: only faint looks link it.
      crowd: fc.array(fc.tuple(spot, fc.double({ min: -0.6, max: 0.6, noNaN: true })), { minLength: 8, maxLength: 16 }),
    });
    fc.assert(
      fc.property(scene, ({ gone, back, crowd }) => {
        const players = gone.map((g, k): TrackEnds => ({ trackId: k + 1, firstT: 0, lastT: 10, firstBox: boxAt(...g.at), lastBox: boxAt(...g.at), lastVel: g.vel, team: null, look: LOOKS[g.look] }));
        const labels = players.map((t, k): TrackLabel => ({ id: `l${k}`, trackId: t.trackId, playerId: PLAYERS[k % 3]! + (k >= 3 ? "b" : ""), startT: 0, endT: 10 }));
        const returning = back.map((b, k): TrackEnds => {
          const [x, y] = gone[b.near % gone.length]!.at;
          const at = boxAt(x + b.off[0], y + b.off[1]);
          return { trackId: 20 + k, firstT: 10 + b.after, lastT: 60, firstBox: at, lastBox: at, lastVel: null, team: null, look: LOOKS[b.look] };
        });
        const centroid = [0, 1, 2, 3].map((i) => LOOKS.reduce((sum, l) => sum + l[i]!, 0) / LOOKS.length);
        const others = crowd.map(([at, wobble], k): TrackEnds => ({ trackId: 100 + k, firstT: CUT, lastT: 60, firstBox: boxAt(...at), lastBox: boxAt(...at), lastVel: null, team: null, look: centroid.map((v, i) => v + (i % 2 ? wobble : -wobble)) }));
        // Only a crowd every option of which is a faint look: one that might really be a player may join.
        const ctx = linkContext([...players, ...returning, ...others], labels, [CUT], ASPECT);
        for (const t of others) {
          const q = queryFor(ctx, t);
          if (!q) continue;
          const own = queryPosterior(q);
          fc.pre(q.options.every((o, k) => o.far && own[k]! < DEFAULT_LINKS.minRunnerUp));
        }
        const alone = suggestLabels([...players, ...returning], labels, [CUT], ASPECT);
        const beside = suggestLabels([...players, ...returning, ...others], labels, [CUT], ASPECT);
        expect(new Map([...beside].filter(([id]) => id < 100))).toEqual(alone);
      }),
      { numRuns: 60 },
    );
  });
});
