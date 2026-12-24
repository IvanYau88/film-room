import { describe, expect, it } from "vitest";
import type { Box, TrackEnds, TrackLabel } from "./labels";
import {
  steadyStart,
  DEFAULT_LINKS,
  edgeOf,
  linkContext,
  linkLogLikelihood,
  linkParamsFor,
  REID_CLIP_LOOKS,
  REID_LOOKS,
  shortlist,
  lookDistance,
  lookLogRatio,
  medianLook,
  suggestLabels,
  trailingVelocity,
} from "./links";

const ASPECT = 16 / 9;

const label = (trackId: number, playerId: string, startT: number, endT: number): TrackLabel => ({
  id: `l${trackId}-${startT}`,
  trackId,
  playerId,
  startT,
  endT,
});

/** A box `h` tall (a fraction of the frame height) with its centre at (cx, cy). */
const box = (cx: number, cy: number, h = 0.1): Box => [cx - h / 3 / ASPECT, cy - h / 2, h / 3 / ASPECT, h];

interface TrackSpec {
  trackId: number;
  firstT: number;
  lastT: number;
  first: Box;
  last: Box;
  /** Normalized frame units per second at the end. */
  vel?: [number, number];
}
const track = ({ trackId, firstT, lastT, first, last, vel }: TrackSpec): TrackEnds => ({
  trackId,
  firstT,
  lastT,
  firstBox: first,
  lastBox: last,
  lastVel: vel ?? null,
  team: null,
});

/** A named player's track, ending at (cx, cy) at time `end`, moving `vel`. */
const ended = (trackId: number, end: number, cx: number, cy: number, vel: [number, number] = [0, 0], h = 0.1) =>
  track({ trackId, firstT: 0, lastT: end, first: box(cx, cy, h), last: box(cx, cy, h), vel });

/** A new track starting at (cx, cy) at time `start`. */
const started = (trackId: number, start: number, cx: number, cy: number, h = 0.1) =>
  track({ trackId, firstT: start, lastT: start + 30, first: box(cx, cy, h), last: box(cx, cy, h) });

const suggest = (tracks: TrackEnds[], labels: TrackLabel[], cuts: number[] = []) => suggestLabels(tracks, labels, cuts, ASPECT);

describe("trailingVelocity", () => {
  const line = (n: number, dt: number, vx: number, vy: number) =>
    Array.from({ length: n }, (_, i) => [i * dt, 0.2 + vx * i * dt, 0.5 + vy * i * dt] as const);

  it("is the slope of the last half second", () => {
    const [vx, vy] = trailingVelocity(line(30, 0.067, 0.05, -0.02))!;
    expect(vx).toBeCloseTo(0.05, 6);
    expect(vy).toBeCloseTo(-0.02, 6);
  });

  it("ignores how the track moved before that", () => {
    const samples = [...line(20, 0.067, 0.5, 0.5), ...line(10, 0.067, 0, 0).map(([t, x, y]) => [t + 1.4, x, y] as const)];
    const [vx, vy] = trailingVelocity(samples)!;
    expect(Math.abs(vx)).toBeLessThan(0.1);
    expect(Math.abs(vy)).toBeLessThan(0.1);
  });

  it("is null when there is too little to tell", () => {
    expect(trailingVelocity([])).toBeNull();
    expect(trailingVelocity(line(2, 0.067, 0.1, 0))).toBeNull();
    expect(
      trailingVelocity([
        [1, 0.2, 0.2],
        [1, 0.3, 0.3],
        [1, 0.4, 0.4],
      ]),
    ).toBeNull();
  });
});

describe("edgeOf", () => {
  it("finds the frame edge a box touches", () => {
    expect(edgeOf([0.9855, 0.7391, 0.0145, 0.1267], 0.005)).toBe("right");
    expect(edgeOf([0, 0.4, 0.02, 0.1], 0.005)).toBe("left");
    expect(edgeOf([0.4, 0.001, 0.02, 0.1], 0.005)).toBe("top");
    expect(edgeOf([0.4, 0.9, 0.02, 0.1], 0.005)).toBe("bottom");
    expect(edgeOf([0.4, 0.4, 0.02, 0.1], 0.005)).toBeNull();
  });
});

describe("suggestLabels", () => {
  it("suggests the player of a labelled track that broke just before, nearby", () => {
    const tracks = [ended(1, 10, 0.3, 0.5), started(2, 11, 0.31, 0.51), started(3, 11, 0.8, 0.2)];
    const s = suggest(tracks, [label(1, "joel", 0, 10)]);
    expect(s.get(2)).toMatchObject({ playerId: "joel", fromTrackId: 1 });
    expect(s.get(2)!.confidence).toBeGreaterThan(0.9);
    expect(s.get(2)!.alternative).toBeUndefined();
    expect(s.has(3)).toBe(false);
    expect(s.has(1)).toBe(false);
  });

  it("does not suggest across a scene cut, after a long gap, or a player already placed", () => {
    const a = ended(1, 10, 0.3, 0.5);
    const b = started(2, 11, 0.3, 0.5);
    const labels = [label(1, "joel", 0, 10)];
    expect(suggest([a, b], labels).size).toBe(1);
    expect(suggest([a, b], labels, [10.5]).size).toBe(0);
    expect(suggest([a, started(2, 25, 0.3, 0.5)], labels).size).toBe(0);
    const elsewhere = ended(3, 30, 0.7, 0.5);
    expect(suggest([a, b, elsewhere], [...labels, label(3, "joel", 10.5, 30)]).has(2)).toBe(false);
  });

  it("skips tracks that already have a label where they start", () => {
    const tracks = [ended(1, 10, 0.3, 0.5), started(2, 11, 0.3, 0.5)];
    expect(suggest(tracks, [label(1, "joel", 0, 10), label(2, "rory", 11, 40)]).size).toBe(0);
  });

  it("measures distance in the frame's own aspect, not in normalized units", () => {
    // 0.08 across is 0.142 frame heights (1.42 box heights); 0.08 down is 0.8 box heights.
    const labels = [label(1, "joel", 0, 10)];
    const across = suggest([ended(1, 10, 0.3, 0.5), started(2, 15, 0.38, 0.5)], labels).get(2)?.confidence ?? 0;
    const down = suggest([ended(1, 10, 0.3, 0.5), started(2, 15, 0.3, 0.58)], labels).get(2)?.confidence ?? 0;
    expect(across).toBeLessThan(down);
    // The same pair on a square frame is a different distance.
    const a = ended(1, 10, 0.3, 0.5);
    const b = started(2, 15, 0.38, 0.5);
    expect(linkLogLikelihood(a, b, ASPECT)).toBeLessThan(linkLogLikelihood(a, b, 1));
  });

  it("follows a player who was running, not the last place they were seen", () => {
    const labels = [label(1, "joel", 0, 10)];
    const ahead = started(2, 12, 0.5, 0.5); // 0.2 on at ~0.2 frames/s, two seconds later
    const behind = started(2, 12, 0.1, 0.5);
    const running = ended(1, 10, 0.3, 0.5, [0.2, 0]);
    expect(suggest([running, ahead], labels).get(2)?.confidence ?? 0).toBeGreaterThan(
      suggest([running, behind], labels).get(2)?.confidence ?? 0,
    );
  });

  it("offers a gap of several seconds that the old 3 s window gave up on", () => {
    const tracks = [ended(1, 10, 0.3, 0.5), started(2, 16, 0.31, 0.5)];
    expect(suggest(tracks, [label(1, "joel", 0, 10)]).get(2)?.playerId).toBe("joel");
  });

  it("does not name a bench player or spectator who starts near a named player", () => {
    // Close (about 2 box heights) but a third of the size: a person far away, not joel coming back.
    const tracks = [ended(1, 10, 0.3, 0.5), started(2, 10.5, 0.32, 0.54, 0.03)];
    expect(suggest(tracks, [label(1, "joel", 0, 10)]).size).toBe(0);
    // And one that is the right size but nowhere near, among a crowd that left together.
    const crowd = [ended(1, 10, 0.3, 0.5), ended(3, 10, 0.34, 0.5), started(2, 10.5, 0.9, 0.9)];
    expect(suggest(crowd, [label(1, "joel", 0, 10), label(3, "rory", 0, 10)]).size).toBe(0);
  });

  describe("players that broke together", () => {
    // joel runs right (0.2 frames/s) from just left of rory, who stands still, and both come back a second later.
    const joel = ended(1, 10, 0.4, 0.5, [0.2, 0]);
    const rory = ended(3, 10, 0.46, 0.5);
    const labels = [label(1, "joel", 0, 10), label(3, "rory", 0, 10)];
    const joshBack = started(2, 11, 0.49, 0.5); // 0.4 + 0.2 * 0.43
    const ryanBack = started(4, 11, 0.46, 0.5);

    it("does not name the nearest player when a closer-looking one is ruled out by their motion", () => {
      // Nearest-wins would offer rory (0.03 away, against joel's 0.09) to both new tracks.
      const s = suggest([joel, rory, joshBack, ryanBack], labels);
      expect(s.get(2)?.playerId).not.toBe("rory");
      expect(s.get(4)?.playerId).not.toBe("joel");
      expect(s.get(2)).toMatchObject({ playerId: "joel" });
      expect(s.get(4)).toMatchObject({ playerId: "rory" });
    });

    it("gives a player to at most one of the tracks that start together", () => {
      // Two tracks both look like rory; at most one of them can be, so neither is named for certain
      // (nearest-wins would offer rory to both).
      const twin = started(5, 11, 0.47, 0.5);
      const s = suggest([rory, ryanBack, twin], [label(3, "rory", 0, 10)]);
      expect([4, 5].filter((id) => (s.get(id)?.confidence ?? 0) >= 0.9)).toEqual([]);
    });

    it("lets one player continue several tracks in turn", () => {
      const first = track({ trackId: 2, firstT: 11, lastT: 12, first: box(0.3, 0.5), last: box(0.3, 0.5) });
      const second = track({ trackId: 4, firstT: 13, lastT: 40, first: box(0.3, 0.5), last: box(0.3, 0.5) });
      const s = suggest([ended(1, 10, 0.3, 0.5), first, second], [label(1, "joel", 0, 10)]);
      expect(s.get(2)?.playerId).toBe("joel");
      expect(s.get(4)?.playerId).toBe("joel");
    });

    it("names each of one player's breaks across a whole game", () => {
      // joel breaks once a minute; breaks that never share the screen do not compete for him.
      const tracks: TrackEnds[] = [];
      const labels: TrackLabel[] = [];
      for (let k = 0; k < 30; k++) {
        const t0 = 60 * k;
        tracks.push(track({ trackId: 100 + k, firstT: t0, lastT: t0 + 10, first: box(0.3, 0.5), last: box(0.3, 0.5) }));
        labels.push(label(100 + k, "joel", t0, t0 + 10));
        tracks.push(track({ trackId: 200 + k, firstT: t0 + 11, lastT: t0 + 30, first: box(0.31, 0.5), last: box(0.31, 0.5) }));
      }
      const s = suggest(tracks, labels);
      for (let k = 0; k < 30; k++) expect(s.get(200 + k)).toMatchObject({ playerId: "joel", fromTrackId: 100 + k });
    });

    it("names nobody in a crowd too big to weigh together", () => {
      // Eight players leave from one spot and eight tracks come back there: too many to enumerate jointly.
      // Nearby, one track comes back on top of sam, and another, two box heights off, could be sam too.
      const bh = 0.1 / ASPECT;
      const crowd = Array.from({ length: 8 }, (_, k) => ended(10 + k, 10, 0.3, 0.5));
      const back = Array.from({ length: 8 }, (_, k) => started(30 + k, 10.5, 0.3, 0.5));
      const sam = ended(1, 10, 0.3 + 3 * bh, 0.5);
      const onSam = started(2, 10.5, 0.3 + 3 * bh, 0.5);
      const nearSam = started(3, 10.5, 0.3 + 5 * bh, 0.5);
      const labels = [label(1, "sam", 0, 10), ...crowd.map((t, k) => label(t.trackId, `p${k}`, 0, 10))];
      const s = suggest([...crowd, ...back, sam, onSam, nearSam], labels);
      expect(s.size).toBe(0);
    });

    it("offers the two players when it cannot tell which is which", () => {
      // Two players standing 1.5 box heights apart leave together, one track comes back between them.
      const a = ended(1, 10, 0.4, 0.5);
      const b = ended(3, 10, 0.4 + (0.15 * 1.5) / ASPECT, 0.5);
      const between = started(2, 10.5, 0.4 + (0.15 * 0.75) / ASPECT, 0.5);
      const s = suggest([a, b, between], [label(1, "joel", 0, 10), label(3, "rory", 0, 10)]);
      const got = s.get(2)!;
      expect(got).toBeDefined();
      expect(got.confidence).toBeLessThan(0.9);
      expect(got.alternative).toBeDefined();
      expect(new Set([got.playerId, got.alternative!.playerId])).toEqual(new Set(["joel", "rory"]));
      expect(got.confidence + got.alternative!.confidence).toBeGreaterThanOrEqual(0.9);
      expect(got.confidence).toBeGreaterThanOrEqual(got.alternative!.confidence);
    });
  });

  describe("a player who leaves through the frame edge", () => {
    // Track 28 of the 45 s drone test clip walks out of the right edge at 35.77 s; track 47 comes back
    // in at the right edge at 43.51 s, 7.7 s later.
    const out = track({
      trackId: 28,
      firstT: 21.154,
      lastT: 35.769,
      first: [0.8759, 0.6344, 0.0235, 0.1287],
      last: [0.9855, 0.7391, 0.0145, 0.1267],
      vel: [0.0339, 0.056],
    });
    const back = track({
      trackId: 47,
      firstT: 43.51,
      lastT: 44.912,
      first: [0.9891, 0.6107, 0.0109, 0.1134],
      last: [0.8553, 0.5364, 0.0302, 0.0863],
    });
    const labels = [label(28, "sam", 21.154, 35.769)];

    it("suggests the real 7.7 s break", () => {
      const got = suggest([out, back], labels).get(47);
      expect(got).toMatchObject({ playerId: "sam", fromTrackId: 28 });
      expect(got!.confidence).toBeGreaterThanOrEqual(0.9);
    });

    it("is surer for coming back at the edge they left by than for anywhere else", () => {
      const without = { ...DEFAULT_LINKS, edgeWeight: 1e-9, elseEdgeShare: 0 };
      const conf = (p = DEFAULT_LINKS) => suggestLabels([out, back], labels, [], 16 / 9, p).get(47)?.confidence ?? 0;
      expect(conf()).toBeGreaterThan(conf(without));
      // Lower down the same edge is the same player; the left edge is not.
      expect(linkLogLikelihood(out, back, 16 / 9)).toBeGreaterThan(
        linkLogLikelihood(out, { ...back, firstBox: [0, 0.6107, 0.0109, 0.1134] }, 16 / 9),
      );
    });

    it("does not make a bench player at the edge into the player who left", () => {
      const small = { ...back, firstBox: [0.9891, 0.6107, 0.0036, 0.0378] as Box };
      expect(suggest([out, small], labels).has(47)).toBe(false);
    });
  });

  describe("runs imported before end velocities were recorded", () => {
    it("still names an easy single break, and stays unsure about a crowd", () => {
      const lone = [{ ...ended(1, 10, 0.3, 0.5), lastVel: undefined }, started(2, 11, 0.31, 0.5)];
      expect(suggest(lone, [label(1, "joel", 0, 10)]).get(2)?.playerId).toBe("joel");
      const a = { ...ended(1, 10, 0.4, 0.5), lastVel: undefined };
      const b = { ...ended(3, 10, 0.43, 0.5), lastVel: undefined };
      const s = suggest([a, b, started(2, 13, 0.415, 0.5)], [label(1, "joel", 0, 10), label(3, "rory", 0, 10)]);
      // Without velocities the two players cannot be told apart: both are offered, neither is certain.
      expect(s.get(2)?.alternative).toBeDefined();
      expect(s.get(2)!.confidence).toBeLessThan(0.9);
    });
  });
});

describe("looks", () => {
  /** Looks: Joel and Rory dress differently; a near copy of Joel's is about 1 apart, Rory's about 9. */
  const JOEL = [1, 0, 0, 2];
  const RORY = [-5, 6, 1, -2];
  const nearJosh = [1.6, 0.4, -0.3, 2.5];
  const like = (look: number[]) => look.map((x, i) => x + (i % 2 ? 0.3 : -0.3));
  const withLook = (t: TrackEnds, look: number[] | null) => ({ ...t, look });

  it("weighs a look as same player against two different people", () => {
    expect(lookLogRatio(1.5)).toBeGreaterThan(2);
    expect(lookLogRatio(2.7)).toBeGreaterThan(0);
    expect(lookLogRatio(8)).toBeLessThan(-2);
    expect(lookLogRatio(0.01)).toBe(DEFAULT_LINKS.lookMaxLogRatio);
    expect(lookLogRatio(1000)).toBe(-DEFAULT_LINKS.lookMaxLogRatio);
    expect(lookDistance([0, 0], [3, 4])).toBe(5);
    expect(lookDistance([0, 0], null)).toBeNull();
    expect(lookDistance([0, 0], [1, 2, 3])).toBeNull();
    expect(
      medianLook([
        [1, 10],
        [3, 30],
        [2, 20],
      ]),
    ).toEqual([2, 20]);
  });

  it("names a player again after a scene cut when the new track looks like them", () => {
    const joel = withLook(ended(1, 10, 0.3, 0.5), JOEL);
    const rory = withLook(ended(2, 10, 0.6, 0.5), RORY);
    const back = withLook(started(3, 40, 0.8, 0.2), nearJosh);
    const labels = [label(1, "joel", 0, 10), label(2, "rory", 0, 10)];
    // Without looks, nobody is suggested across the cut.
    expect(suggest([ended(1, 10, 0.3, 0.5), ended(2, 10, 0.6, 0.5), started(3, 40, 0.8, 0.2)], labels, [20]).size).toBe(0);
    const s = suggest([joel, rory, back], labels, [20]);
    expect(s.get(3)).toMatchObject({ playerId: "joel", fromTrackId: 1 });
    expect(s.get(3)!.confidence).toBeGreaterThanOrEqual(DEFAULT_LINKS.nameThreshold);
  });

  it("does the same long after the player was last seen, but not for a look in between", () => {
    const joel = withLook(ended(1, 10, 0.3, 0.5), JOEL);
    const labels = [label(1, "joel", 0, 10)];
    expect(suggest([joel, withLook(started(3, 300, 0.7, 0.4), nearJosh)], labels).get(3)?.playerId).toBe("joel");
    expect(suggest([joel, withLook(started(3, 300, 0.7, 0.4), [3.5, 2, 1, 0])], labels).has(3)).toBe(false);
  });

  it("shows the coach the player's closest-looking named track, not their last one", () => {
    const joel = withLook(ended(1, 10, 0.3, 0.5), JOEL);
    const last = withLook(track({ trackId: 2, firstT: 12, lastT: 18, first: box(0.5, 0.5), last: box(0.5, 0.5) }), [2, 1, 0, 1]);
    const back = withLook(started(3, 40, 0.8, 0.2), like(JOEL));
    const s = suggest([joel, last, back], [label(1, "joel", 0, 10), label(2, "joel", 12, 18)], [20]);
    expect(s.get(3)).toMatchObject({ playerId: "joel", fromTrackId: 1 });
  });

  it("does not name the one that looks like someone else near where a player vanished", () => {
    // Joel vanishes in a stack and, seconds later, a track starts a step away: motion leans to Joel, the
    // look decides.
    const joel = withLook(ended(1, 10, 0.3, 0.5), JOEL);
    const labels = [label(1, "joel", 0, 10)];
    const at = (look: number[] | null) => suggest([joel, withLook(started(2, 17, 0.4, 0.5), look)], labels).get(2);
    expect(at(nearJosh)?.playerId).toBe("joel");
    expect(at(RORY)).toBeUndefined();
    // Right on the spot a moment later, motion alone is strong enough to stay sure; the look still counts.
    const onSpot = (look: number[] | null) =>
      suggest([joel, withLook(started(2, 10.5, 0.3, 0.5), look)], labels).get(2)!.confidence;
    expect(onSpot(RORY)).toBeLessThan(onSpot(null));
  });

  it("takes a player's look from all their named tracks, so one mistaken name does not move it", () => {
    const named = [
      withLook(ended(1, 10, 0.3, 0.5), JOEL),
      withLook(track({ trackId: 4, firstT: 20, lastT: 30, first: box(0.3, 0.5), last: box(0.3, 0.5) }), [1.2, 0.1, 0, 2]),
      withLook(track({ trackId: 5, firstT: 40, lastT: 50, first: box(0.3, 0.5), last: box(0.3, 0.5) }), RORY),
    ];
    const labels = [label(1, "joel", 0, 10), label(4, "joel", 20, 30), label(5, "joel", 40, 50)];
    const ctx = linkContext(named, labels, [], ASPECT);
    expect(ctx.playerLooks.get("joel")).toEqual([1, 0.1, 0, 2]);
  });

  it("does not suggest a player the coach rejected for that track", () => {
    const joel = withLook(ended(1, 10, 0.3, 0.5), JOEL);
    const back = withLook(started(3, 300, 0.7, 0.4), nearJosh);
    const labels = [label(1, "joel", 0, 10)];
    const rejected = new Map([["joel", new Set([3])]]);
    expect(suggestLabels([joel, back], labels, [], ASPECT, DEFAULT_LINKS, rejected).has(3)).toBe(false);
  });

  it("ranks the likeliest players for the picker, leaving out players on screen elsewhere", () => {
    const a = withLook(ended(1, 10, 0.2, 0.5), JOEL);
    const busyOne = track({ trackId: 2, firstT: 0, lastT: 400, first: box(0.8, 0.5), last: box(0.8, 0.5) });
    const other = withLook(ended(3, 10, 0.5, 0.2), [9, 9, 9, 9]);
    const later = withLook(started(4, 300, 0.6, 0.6), nearJosh);
    const labels = [label(1, "joel", 0, 10), label(2, "sam", 0, 400), label(3, "max", 0, 10)];
    const ctx = linkContext([a, busyOne, other, later], labels, [], ASPECT);
    expect(shortlist(ctx, later)).toEqual(["joel", "max"]);
  });

  it("offers a player whose name ended at a swap for the track that starts right after", () => {
    // Joel's name ends part way through track 1 (the tracker swapped someone in); track 2 starts then.
    const swapped = withLook(track({ trackId: 1, firstT: 0, lastT: 30, first: box(0.3, 0.5), last: box(0.7, 0.5) }), JOEL);
    const next = withLook(started(2, 12.2, 0.32, 0.5), JOEL);
    const labels = [label(1, "joel", 0, 12)];
    const off = linkContext([swapped, next], labels, [], ASPECT, { ...DEFAULT_LINKS, swapPrior: 0 });
    expect(shortlist(off, next)).toEqual([]);
    expect(shortlist(linkContext([swapped, next], labels, [], ASPECT), next)).toEqual(["joel"]);
  });

  it("carries Not them to where the rejected track went", () => {
    // Joel's track ends; a track the coach said is not Joel starts there and breaks again on the same spot.
    const joel = ended(1, 10, 0.5, 0.5);
    const notJosh = track({ trackId: 2, firstT: 10.5, lastT: 13, first: box(0.5, 0.5), last: box(0.5, 0.5), vel: [0, 0] });
    const next = started(3, 13.3, 0.5, 0.5);
    const labels = [label(1, "joel", 0, 10)];
    const without = suggestLabels([joel, notJosh, next], labels, [], ASPECT);
    expect(without.get(3)?.playerId).toBe("joel");
    const rejected = new Map([["joel", new Set([2])]]);
    const s = suggestLabels([joel, notJosh, next], labels, [], ASPECT, DEFAULT_LINKS, rejected);
    expect(s.has(2)).toBe(false);
    expect(s.has(3)).toBe(false);
  });

  it("is unsure when an unnamed player on screen with the named one broke on the same spot", () => {
    // Joel and someone nobody named stand together, both tracks break, one new track starts there.
    const joel = ended(1, 10, 0.3, 0.5);
    const other = track({ trackId: 2, firstT: 2, lastT: 10, first: box(0.31, 0.5), last: box(0.31, 0.5), vel: [0, 0] });
    const labels = [label(1, "joel", 0, 10)];
    const back = started(3, 11, 0.305, 0.5);
    expect(suggest([joel, other, back], labels).has(3)).toBe(false);
    // The look settles it either way.
    const looked = (b: number[]) => suggest([withLook(joel, JOEL), withLook(other, RORY), withLook(back, b)], labels).get(3);
    expect(looked(nearJosh)?.playerId).toBe("joel");
    expect(looked(like(RORY))).toBeUndefined();
    // A track that only started after Joel vanished may be Joel himself, so it does not count against him.
    const later = track({ trackId: 2, firstT: 10.5, lastT: 10.8, first: box(0.31, 0.5), last: box(0.31, 0.5) });
    expect(suggest([joel, later, back], labels).get(3)?.playerId).toBe("joel");
  });

  it("does not follow a named track's motion when its end looks like someone else (a swap inside it)", () => {
    const swapped = { ...withLook(ended(1, 10, 0.3, 0.5), JOEL), lastLook: RORY };
    const labels = [label(1, "joel", 0, 10)];
    // Right where the track ended, a moment later: that is whoever the track swapped to.
    expect(suggest([swapped, withLook(started(2, 10.5, 0.3, 0.5), like(RORY))], labels).has(2)).toBe(false);
    expect(
      suggest([{ ...swapped, lastLook: JOEL }, withLook(started(2, 10.5, 0.3, 0.5), like(RORY))], labels).get(2)?.playerId,
    ).toBe("joel");
    // A track that looks like Joel is still found by its look.
    expect(suggest([swapped, withLook(started(2, 10.5, 0.7, 0.2), nearJosh)], labels).get(2)?.playerId).toBe("joel");
  });

  it("still names a two-player stack jointly when many unrelated tracks look faintly like players", () => {
    // Joel and Rory wear the same jersey and vanish together in a stack; their looks cannot tell the new
    // tracks apart, only motion can. Later, a crowd of unnamed tracks on screen with them each looks faintly
    // like several named players: too many to weigh all together, but nothing to do with the stack.
    const JERSEY = [0, 0, 0, 0];
    const joel = withLook(ended(1, 10, 0.4, 0.5, [0.2, 0]), JERSEY);
    const rory = withLook(ended(3, 10, 0.46, 0.5), JERSEY);
    const joshBack = withLook(started(2, 11, 0.49, 0.5), JERSEY);
    const ryanBack = withLook(started(4, 11, 0.46, 0.5), JERSEY);
    const others = [0, 1, 2].map((k) => withLook(ended(10 + k, 10, 0.1, 0.2 + 0.2 * k), [8, 0, 0, 0]));
    const crowd = Array.from({ length: 16 }, (_, k) => withLook(started(30 + k, 25, 0.05 + 0.05 * k, 0.9), [3.8, 0, 0, 0]));
    const labels = [label(1, "joel", 0, 10), label(3, "rory", 0, 10), ...others.map((t, k) => label(t.trackId, `p${k}`, 0, 10))];
    const s = suggest([joel, rory, joshBack, ryanBack, ...others, ...crowd], labels);
    expect(s.get(2)).toMatchObject({ playerId: "joel" });
    expect(s.get(4)).toMatchObject({ playerId: "rory" });
  });

  it("stays quick on a long film with many named players and looks", () => {
    // 600 tracks in 20 shots of 15 people, 14 of them named in the first shot.
    const tracks: TrackEnds[] = [];
    const labels: TrackLabel[] = [];
    const looks = Array.from({ length: 15 }, (_, p) => [p * 3, (p % 4) * 2, (p % 3) * 2, p % 2]);
    let id = 1;
    for (let shot = 0; shot < 20; shot++) {
      for (let k = 0; k < 30; k++) {
        const p = k % 15;
        const t0 = shot * 70 + (k < 15 ? 0 : 30);
        const look = looks[p]!.map((x, i) => x + ((id * (i + 1)) % 7) * 0.1);
        tracks.push(
          withLook(
            track({ trackId: id, firstT: t0, lastT: t0 + 28, first: box(0.05 + p * 0.06, 0.5), last: box(0.05 + p * 0.06, 0.5) }),
            look,
          ),
        );
        if (shot === 0 && k < 14) labels.push(label(id, `p${p}`, t0, t0 + 28));
        id++;
      }
    }
    const t0 = performance.now();
    const s = suggestLabels(
      tracks,
      labels,
      Array.from({ length: 19 }, (_, i) => (i + 1) * 70 - 1),
      ASPECT,
    );
    expect(performance.now() - t0).toBeLessThan(500);
    expect(s.size).toBeGreaterThan(0);
  });
});

describe("break suggestions with the drone's motion", () => {
  it("weighs where players were on the ground, not where they were in a panning frame", () => {
    // A stands still while the drone pans; B appears on A's spot 1 s later. By then the frame has moved
    // 0.4 of its width, so in the frame B is far from A; carried back through the pan it is where A was.
    const pan = (dx: number) => [1, 0, dx, 0, 1, 0, 0, 0, 1];
    const a: TrackEnds = {
      trackId: 1,
      firstT: 0,
      lastT: 5,
      firstBox: [0.4, 0.5, 0.02, 0.06],
      lastBox: [0.4, 0.5, 0.02, 0.06],
      lastVel: [0.4, 0],
      lastVelSteady: [0, 0],
      team: null,
      firstShot: 0,
      lastShot: 0,
      firstCam: pan(0),
      lastCam: pan(0),
    };
    const b: TrackEnds = {
      trackId: 2,
      firstT: 6,
      lastT: 9,
      firstBox: [0.8, 0.5, 0.02, 0.06],
      lastBox: [0.8, 0.5, 0.02, 0.06],
      team: null,
      firstShot: 0,
      lastShot: 0,
      firstCam: pan(0.4),
      lastCam: pan(0.4),
    };
    expect(steadyStart(a, b)![0]).toBeCloseTo(0.41, 9);
    const steady = linkLogLikelihood(a, b, 16 / 9);
    const inFrame = linkLogLikelihood({ ...a, lastCam: undefined }, b, 16 / 9);
    expect(steady).toBeGreaterThan(inFrame + 2);
    // Another shot: the motion between them is unknown, so the frame is used.
    expect(linkLogLikelihood(a, { ...b, firstShot: 1 }, 16 / 9)).toBeCloseTo(inFrame, 9);
  });
});

describe("linkParamsFor", () => {
  it("uses the reid look numbers for runs read with reid-cnn, the colour ones otherwise", () => {
    expect(linkParamsFor("reid-cnn").lookSame).toEqual(REID_LOOKS.lookSame);
    expect(linkParamsFor("reid-clip").lookDiff).toEqual(REID_CLIP_LOOKS.lookDiff);
    expect(linkParamsFor("reid-clip").endLookMaxDistance).toBe(REID_CLIP_LOOKS.endLookMaxDistance);
    expect(linkParamsFor("reid-clip").swapPrior).toBe(DEFAULT_LINKS.swapPrior);
    expect(linkParamsFor("region-lab-lda")).toBe(DEFAULT_LINKS);
    expect(linkParamsFor(null)).toBe(DEFAULT_LINKS);
  });

  it("uses a retrained model's own numbers when it carries enough pairs", () => {
    const links = {
      look_same: { mean: -0.9, sd: 0.4 },
      look_diff: { mean: 0.1, sd: 0.25 },
      end_look_max_distance: 0.7,
      same_pairs: 120,
      diff_pairs: 900,
    };
    const p = linkParamsFor("reid-clip", links);
    expect(p.lookSame).toEqual({ mean: -0.9, sd: 0.4 });
    expect(p.lookDiff).toEqual({ mean: 0.1, sd: 0.25 });
    expect(p.endLookMaxDistance).toBe(0.7);
    expect(p.swapPrior).toBe(DEFAULT_LINKS.swapPrior);
    // Too few pairs to trust, or colour looks (which compare on another scale): the method's numbers.
    expect(linkParamsFor("reid-clip", { ...links, same_pairs: 5 }).lookSame).toEqual(REID_CLIP_LOOKS.lookSame);
    expect(linkParamsFor("region-lab-lda", links)).toBe(DEFAULT_LINKS);
  });
});
