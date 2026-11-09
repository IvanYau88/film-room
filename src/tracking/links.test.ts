import { describe, expect, it } from "vitest";
import type { Box, TrackEnds, TrackLabel } from "./labels";
import { DEFAULT_LINKS, edgeOf, linkLogLikelihood, suggestLabels, trailingVelocity } from "./links";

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
    expect(trailingVelocity([[1, 0.2, 0.2], [1, 0.3, 0.3], [1, 0.4, 0.4]])).toBeNull();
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
    const s = suggest(tracks, [label(1, "josh", 0, 10)]);
    expect(s.get(2)).toMatchObject({ playerId: "josh", fromTrackId: 1 });
    expect(s.get(2)!.confidence).toBeGreaterThan(0.9);
    expect(s.get(2)!.alternative).toBeUndefined();
    expect(s.has(3)).toBe(false);
    expect(s.has(1)).toBe(false);
  });

  it("does not suggest across a scene cut, after a long gap, or a player already placed", () => {
    const a = ended(1, 10, 0.3, 0.5);
    const b = started(2, 11, 0.3, 0.5);
    const labels = [label(1, "josh", 0, 10)];
    expect(suggest([a, b], labels).size).toBe(1);
    expect(suggest([a, b], labels, [10.5]).size).toBe(0);
    expect(suggest([a, started(2, 25, 0.3, 0.5)], labels).size).toBe(0);
    const elsewhere = ended(3, 30, 0.7, 0.5);
    expect(suggest([a, b, elsewhere], [...labels, label(3, "josh", 10.5, 30)]).has(2)).toBe(false);
  });

  it("skips tracks that already have a label where they start", () => {
    const tracks = [ended(1, 10, 0.3, 0.5), started(2, 11, 0.3, 0.5)];
    expect(suggest(tracks, [label(1, "josh", 0, 10), label(2, "ryan", 11, 40)]).size).toBe(0);
  });

  it("measures distance in the frame's own aspect, not in normalized units", () => {
    // 0.08 across is 0.142 frame heights (1.42 box heights); 0.08 down is 0.8 box heights.
    const labels = [label(1, "josh", 0, 10)];
    const across = suggest([ended(1, 10, 0.3, 0.5), started(2, 15, 0.38, 0.5)], labels).get(2)?.confidence ?? 0;
    const down = suggest([ended(1, 10, 0.3, 0.5), started(2, 15, 0.3, 0.58)], labels).get(2)?.confidence ?? 0;
    expect(across).toBeLessThan(down);
    // The same pair on a square frame is a different distance.
    const a = ended(1, 10, 0.3, 0.5);
    const b = started(2, 15, 0.38, 0.5);
    expect(linkLogLikelihood(a, b, ASPECT)).toBeLessThan(linkLogLikelihood(a, b, 1));
  });

  it("follows a player who was running, not the last place they were seen", () => {
    const labels = [label(1, "josh", 0, 10)];
    const ahead = started(2, 12, 0.5, 0.5); // 0.2 on at ~0.2 frames/s, two seconds later
    const behind = started(2, 12, 0.1, 0.5);
    const running = ended(1, 10, 0.3, 0.5, [0.2, 0]);
    expect(suggest([running, ahead], labels).get(2)?.confidence ?? 0).toBeGreaterThan(
      suggest([running, behind], labels).get(2)?.confidence ?? 0,
    );
  });

  it("offers a gap of several seconds that the old 3 s window gave up on", () => {
    const tracks = [ended(1, 10, 0.3, 0.5), started(2, 16, 0.31, 0.5)];
    expect(suggest(tracks, [label(1, "josh", 0, 10)]).get(2)?.playerId).toBe("josh");
  });

  it("does not name a bench player or spectator who starts near a named player", () => {
    // Close (about 2 box heights) but a third of the size: a person far away, not josh coming back.
    const tracks = [ended(1, 10, 0.3, 0.5), started(2, 10.5, 0.32, 0.54, 0.03)];
    expect(suggest(tracks, [label(1, "josh", 0, 10)]).size).toBe(0);
    // And one that is the right size but nowhere near, among a crowd that left together.
    const crowd = [ended(1, 10, 0.3, 0.5), ended(3, 10, 0.34, 0.5), started(2, 10.5, 0.9, 0.9)];
    expect(suggest(crowd, [label(1, "josh", 0, 10), label(3, "ryan", 0, 10)]).size).toBe(0);
  });

  describe("players that broke together", () => {
    // josh runs right (0.2 frames/s) from just left of ryan, who stands still, and both come back a second later.
    const josh = ended(1, 10, 0.4, 0.5, [0.2, 0]);
    const ryan = ended(3, 10, 0.46, 0.5);
    const labels = [label(1, "josh", 0, 10), label(3, "ryan", 0, 10)];
    const joshBack = started(2, 11, 0.49, 0.5); // 0.4 + 0.2 * 0.43
    const ryanBack = started(4, 11, 0.46, 0.5);

    it("does not name the nearest player when a closer-looking one is ruled out by their motion", () => {
      // Nearest-wins would offer ryan (0.03 away, against josh's 0.09) to both new tracks.
      const s = suggest([josh, ryan, joshBack, ryanBack], labels);
      expect(s.get(2)?.playerId).not.toBe("ryan");
      expect(s.get(4)?.playerId).not.toBe("josh");
      expect(s.get(2)).toMatchObject({ playerId: "josh" });
      expect(s.get(4)).toMatchObject({ playerId: "ryan" });
    });

    it("gives a player to at most one of the tracks that start together", () => {
      // Two tracks both look like ryan; at most one of them can be, so neither is named for certain
      // (nearest-wins would offer ryan to both).
      const twin = started(5, 11, 0.47, 0.5);
      const s = suggest([ryan, ryanBack, twin], [label(3, "ryan", 0, 10)]);
      expect([4, 5].filter((id) => (s.get(id)?.confidence ?? 0) >= 0.9)).toEqual([]);
    });

    it("lets one player continue several tracks in turn", () => {
      const first = track({ trackId: 2, firstT: 11, lastT: 12, first: box(0.3, 0.5), last: box(0.3, 0.5) });
      const second = track({ trackId: 4, firstT: 13, lastT: 40, first: box(0.3, 0.5), last: box(0.3, 0.5) });
      const s = suggest([ended(1, 10, 0.3, 0.5), first, second], [label(1, "josh", 0, 10)]);
      expect(s.get(2)?.playerId).toBe("josh");
      expect(s.get(4)?.playerId).toBe("josh");
    });

    it("names each of one player's breaks across a whole game", () => {
      // josh breaks once a minute; breaks that never share the screen do not compete for him.
      const tracks: TrackEnds[] = [];
      const labels: TrackLabel[] = [];
      for (let k = 0; k < 30; k++) {
        const t0 = 60 * k;
        tracks.push(track({ trackId: 100 + k, firstT: t0, lastT: t0 + 10, first: box(0.3, 0.5), last: box(0.3, 0.5) }));
        labels.push(label(100 + k, "josh", t0, t0 + 10));
        tracks.push(track({ trackId: 200 + k, firstT: t0 + 11, lastT: t0 + 30, first: box(0.31, 0.5), last: box(0.31, 0.5) }));
      }
      const s = suggest(tracks, labels);
      for (let k = 0; k < 30; k++) expect(s.get(200 + k)).toMatchObject({ playerId: "josh", fromTrackId: 100 + k });
    });

    it("stays honest about a crowd too big to weigh together", () => {
      // Eight players leave from one spot and eight tracks come back there: too many to enumerate jointly.
      // Nearby, one track comes back between josh and ryan, who stood 1.5 box heights apart.
      const bh = 0.1 / ASPECT;
      const crowd = Array.from({ length: 8 }, (_, k) => ended(10 + k, 10, 0.3, 0.5));
      const back = Array.from({ length: 8 }, (_, k) => started(30 + k, 10.5, 0.3, 0.5));
      const josh = ended(1, 10, 0.3 + 3 * bh, 0.5);
      const ryan = ended(3, 10, 0.3 + 4.5 * bh, 0.5);
      const between = started(2, 10.5, 0.3 + 3.75 * bh, 0.5);
      const labels = [
        label(1, "josh", 0, 10),
        label(3, "ryan", 0, 10),
        ...crowd.map((t, k) => label(t.trackId, `p${k}`, 0, 10)),
      ];
      const s = suggest([...crowd, ...back, josh, ryan, between], labels);
      // Each crowd track is any of eight players: no name.
      for (const t of back) expect(s.has(t.trackId)).toBe(false);
      // The track between two players is offered as one of them, never named alone.
      const got = s.get(2)!;
      expect(got).toBeDefined();
      expect(got.confidence).toBeLessThan(0.9);
      expect(new Set([got.playerId, got.alternative?.playerId])).toEqual(new Set(["josh", "ryan"]));
    });

    it("offers the two players when it cannot tell which is which", () => {
      // Two players standing 1.5 box heights apart leave together, one track comes back between them.
      const a = ended(1, 10, 0.4, 0.5);
      const b = ended(3, 10, 0.4 + (0.15 * 1.5) / ASPECT, 0.5);
      const between = started(2, 10.5, 0.4 + (0.15 * 0.75) / ASPECT, 0.5);
      const s = suggest([a, b, between], [label(1, "josh", 0, 10), label(3, "ryan", 0, 10)]);
      const got = s.get(2)!;
      expect(got).toBeDefined();
      expect(got.confidence).toBeLessThan(0.9);
      expect(got.alternative).toBeDefined();
      expect(new Set([got.playerId, got.alternative!.playerId])).toEqual(new Set(["josh", "ryan"]));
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
      expect(suggest(lone, [label(1, "josh", 0, 10)]).get(2)?.playerId).toBe("josh");
      const a = { ...ended(1, 10, 0.4, 0.5), lastVel: undefined };
      const b = { ...ended(3, 10, 0.43, 0.5), lastVel: undefined };
      const s = suggest([a, b, started(2, 13, 0.415, 0.5)], [label(1, "josh", 0, 10), label(3, "ryan", 0, 10)]);
      // Without velocities the two players cannot be told apart: both are offered, neither is certain.
      expect(s.get(2)?.alternative).toBeDefined();
      expect(s.get(2)!.confidence).toBeLessThan(0.9);
    });
  });
});
