import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { nameConflicts } from "./conflicts";
import { acceptProblem, findPlayer, type FindNumbers } from "./find";
import { planLabel, type Box, type TrackEnds, type TrackLabel } from "./labels";

// Invariants of "Find all" (docs/invariants.md): what the list offers under "Accept all" is what the accept
// route takes, and what the accept route takes never puts the player on two boxes at once.

const ASPECT = 16 / 9;
const box = (cx: number, cy: number, h = 0.1): Box => [cx - h / 3 / ASPECT, cy - h / 2, h / 3 / ASPECT, h];
const track = (trackId: number, firstT: number, lastT: number, cx: number, look: number[] | null, jersey?: Record<string, number>): TrackEnds => ({
  trackId,
  firstT,
  lastT,
  firstBox: box(cx, 0.5),
  lastBox: box(cx, 0.5),
  lastVel: null,
  team: null,
  look,
  ...(jersey ? { jersey } : {}),
});
const whole = (t: TrackEnds, playerId: string, id = `l${t.trackId}`): TrackLabel => ({ id, trackId: t.trackId, playerId, startT: t.firstT, endT: t.lastT });

const LOOKS: Record<string, number[]> = { p1: [0, 0, 0, 0], p2: [4, 0, 0, 0], p3: [0, 4, 0, 0] };
const NUMBERS: Record<string, string> = { p1: "17", p2: "23", p3: "8" };
const numbersFor = (playerId: string): FindNumbers => ({ own: NUMBERS[playerId]!, roster: new Set(Object.values(NUMBERS)) });

/** A film: tracks at their own spots, some looking like a player, some saying a number, some named. */
const world = fc
  .array(
    fc.record({
      firstT: fc.integer({ min: 0, max: 60 }).map((v) => v / 2),
      len: fc.integer({ min: 0, max: 30 }).map((v) => v / 2),
      cx: fc.integer({ min: 1, max: 9 }).map((v) => v / 10),
      like: fc.constantFrom("p1", "p2", "p3", null),
      noise: fc.integer({ min: 0, max: 20 }).map((v) => v / 10),
      says: fc.option(fc.constantFrom("p1", "p2", "p3"), { freq: 4 }),
      named: fc.option(fc.constantFrom("p1", "p2", "p3"), { freq: 2 }),
    }),
    { minLength: 1, maxLength: 10 },
  )
  .map((rows) => {
    const tracks = rows.map((r, k) =>
      track(
        k + 1,
        r.firstT,
        r.firstT + r.len,
        r.cx,
        r.like ? LOOKS[r.like]!.map((v, i) => v + (i === 3 ? r.noise : 0)) : [9, 9, 9, 9],
        r.says ? { [NUMBERS[r.says]!]: 6 } : undefined,
      ),
    );
    // The coach's names: whole tracks, never one player on two boxes at once (as the label route keeps them).
    const labels: TrackLabel[] = [];
    rows.forEach((r, k) => {
      const t = tracks[k]!;
      if (!r.named || labels.some((l) => l.playerId === r.named && l.startT <= t.lastT && t.firstT <= l.endT)) return;
      labels.push(whole(t, r.named));
    });
    return { tracks, labels };
  });

describe("findPlayer and the accept route", () => {
  // COUNTEREXAMPLE. "Accept all" takes the likely tracks that conflict with no likelier one in the list, but the
  // list never checks them against the player's own names, which the accept route does (`acceptProblem`), so
  // "Accept all" is refused with "Tracks 1 and 2 are on screen at the same time" and names nothing. Two ways in:
  // - a track saying the player's number (score 0.97) while the player is named on another box: p1 (17) named on
  //   track 1 from 0 to 20 s, track 2 from 5 to 15 s reads 17;
  // - a track that starts less than `busySlackSec` (0.5 s) before the player's name on another box ends, as at a
  //   hand-off where the tracker starts the new box a moment before dropping the old: p1 named on track 1 to
  //   10 s, track 2 from 9.7 s looks like p1 (score 0.98).
  it.fails("offers under Accept all only tracks the accept route takes", () => {
    const byNumber = (() => {
      const named = track(1, 0, 20, 0.2, LOOKS.p1!);
      return { tracks: [named, track(2, 5, 15, 0.7, [9, 9, 9, 9], { "17": 6 })], labels: [whole(named, "p1")] };
    })();
    const handOff = (() => {
      const named = track(1, 0, 10, 0.2, LOOKS.p1!);
      return { tracks: [named, track(2, 9.7, 20, 0.7, LOOKS.p1!)], labels: [whole(named, "p1")] };
    })();
    fc.assert(
      fc.property(world, fc.constantFrom("p1", "p2", "p3"), ({ tracks, labels }, playerId) => {
        const found = findPlayer(playerId, tracks, labels, [], ASPECT, new Map(), undefined, undefined, numbersFor(playerId));
        const all = found.candidates.filter((c) => c.likely && c.conflictsWith === null).map((c) => tracks.find((t) => t.trackId === c.trackId)!);
        expect(acceptProblem(playerId, all, labels)).toBeNull();
      }),
      { examples: [[byNumber, "p1"], [handOff, "p1"]], numRuns: 300 },
    );
  });

  it("never lists a named track, and lists each track once", () => {
    fc.assert(
      fc.property(world, fc.constantFrom("p1", "p2", "p3"), ({ tracks, labels }, playerId) => {
        const found = findPlayer(playerId, tracks, labels, [], ASPECT, new Map(), undefined, undefined, numbersFor(playerId));
        const named = new Set(labels.map((l) => l.trackId));
        const ids = found.candidates.map((c) => c.trackId);
        expect(new Set(ids).size).toBe(ids.length);
        for (const c of found.candidates) {
          expect(named.has(c.trackId)).toBe(false);
          expect(c.score).toBeGreaterThanOrEqual(0);
          expect(c.score).toBeLessThanOrEqual(1);
          if (c.conflictsWith !== null) expect(ids).toContain(c.conflictsWith);
        }
      }),
      { numRuns: 300 },
    );
  });

  it("names nobody twice at once when the accept route takes a set", () => {
    // Whatever set the coach ticks: if `acceptProblem` lets it through, naming those tracks whole leaves the
    // player on one box at a time.
    fc.assert(
      fc.property(world, fc.constantFrom("p1", "p2", "p3"), fc.array(fc.nat({ max: 9 }), { maxLength: 5 }), ({ tracks, labels }, playerId, picks) => {
        const accept = [...new Set(picks.map((k) => tracks[k % tracks.length]!))];
        fc.pre(acceptProblem(playerId, accept, labels) === null);
        let after = labels;
        for (const t of accept) {
          const c = planLabel(after.filter((l) => l.trackId === t.trackId), { startT: t.firstT, endT: t.lastT }, playerId);
          after = [...after.filter((l) => !c.remove.includes(l.id)), ...c.add.map((a, k) => ({ id: `n${t.trackId}-${k}`, trackId: t.trackId, ...a }))];
        }
        expect(nameConflicts(after).filter((c) => c.playerId === playerId)).toEqual([]);
      }),
      { numRuns: 300 },
    );
  });
});
