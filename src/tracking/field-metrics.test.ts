import { describe, expect, it } from "vitest";
import { FIELDS, type FrameMapping, type Mat3, type Vec2 } from "./field";
import { dropSinglePointSpikes, fieldMetrics, groundPerPixel, hullArea, MAX_SPEED_RES_M, pathStats, playerStats, smoothPath, spaceControl, splitAtJumps } from "./field-metrics";
import type { TrackingFrame } from "./schema";

const field = FIELDS.wfdf;

describe("path statistics", () => {
  const run = (speed: number, sec: number, hz = 15) =>
    Array.from({ length: Math.round(sec * hz) + 1 }, (_, k) => ({ t: k / hz, p: [10 + speed * (k / hz), 10] as Vec2 }));

  it("reads distance and top speed of a steady run", () => {
    const s = pathStats(smoothPath(run(5, 4)));
    expect(s.distanceM).toBeGreaterThan(18);
    expect(s.distanceM).toBeLessThan(20.5);
    expect(s.topSpeedMs!).toBeCloseTo(5, 0);
    expect(s.mappedSec).toBeCloseTo(4, 1);
  });

  it("leaves out a one-frame jump and steps across a gap", () => {
    const path = run(3, 4);
    path[20] = { ...path[20]!, p: [60, 30] };
    const s = pathStats(smoothPath(path));
    expect(s.topSpeedMs!).toBeLessThan(4);
    expect(s.distanceM).toBeLessThan(13);

    const gap = run(3, 4).filter((p) => p.t < 1 || p.t > 3);
    expect(pathStats(gap).distanceM).toBeCloseTo(6, 0);
  });

  it("keeps an impossible speed out of the top speed", () => {
    expect(pathStats(run(20, 2)).topSpeedMs).toBeNull();
  });

  it("counts each fast run once, and none at a jog", () => {
    // Jog, sprint, jog, sprint: two fast runs.
    const legs = [2, 6, 2, 6].map((v, n) => run(v, 3).map((pt) => ({ t: pt.t + n * 3.2, p: pt.p })));
    let x = 0;
    const path = legs.flatMap((leg, n) => {
      const start = x;
      const speed = [2, 6, 2, 6][n]!;
      x += speed * 3.2;
      return leg.map((pt) => ({ t: pt.t, p: [start + (pt.p[0] - 10), 10] as Vec2 }));
    });
    expect(pathStats(smoothPath(path)).fastRuns).toBe(2);
    expect(pathStats(smoothPath(run(3, 6))).fastRuns).toBe(0);
    expect(pathStats(smoothPath(run(5, 6))).fastRuns).toBe(1);
  });
});

describe("team shape", () => {
  it("measures the hull of a team", () => {
    expect(
      hullArea([
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [5, 5],
      ]),
    ).toBeCloseTo(100);
    expect(
      hullArea([
        [0, 0],
        [1, 1],
      ]),
    ).toBe(0);
  });

  it("splits the field between two mirrored teams", () => {
    const c = spaceControl(field, [
      { team: "A", at: [25, 18.5] },
      { team: "B", at: [75, 18.5] },
    ])!;
    expect(c.A).toBeCloseTo(0.5, 2);
    expect(c.A + c.B).toBeCloseTo(1);
    expect(spaceControl(field, [{ team: "A", at: [1, 1] }])).toBeNull();
  });
});

describe("fieldMetrics", () => {
  // The picture is the field scaled down: 1 normalized unit = 100 m.
  const H: Mat3 = [100, 0, 0, 0, 100, 0, 0, 0, 1];
  const mapping: FrameMapping = { homography: H, anchorId: "a", carrySec: 0 };
  const box = (at: Vec2): [number, number, number, number] => [at[0] / 100 - 0.005, at[1] / 100 - 0.02, 0.01, 0.02];

  const frames: TrackingFrame[] = Array.from({ length: 31 }, (_, k) => {
    const t = k / 15;
    return {
      i: k,
      t,
      dets: [
        { track_id: 1, box: box([20 + 4 * t, 10]), conf: 0.9 },
        { track_id: 2, box: box([20, 20]), conf: 0.9 },
        { track_id: 3, box: box([30, 15]), conf: 0.9 },
        { track_id: 4, box: box([60, 10]), conf: 0.9 },
        { track_id: 5, box: box([60, 30]), conf: 0.9 },
        { track_id: 6, box: box([70, 20]), conf: 0.9 },
        { track_id: 9, box: box([5, 5]), conf: 0.9 },
      ],
    };
  });
  const teams = new Map<number, "A" | "B" | null>([
    [1, "A"],
    [2, "A"],
    [3, "A"],
    [4, "B"],
    [5, "B"],
    [6, "B"],
  ]);

  it("summarizes players and teams over the mapped frames", () => {
    const maps = frames.map((_, k) => (k < 30 ? mapping : null));
    const m = fieldMetrics({ frames, mappings: maps, field, teams, hidden: new Set([9]) });
    expect(m.mappedShare).toBeCloseTo(30 / 31);
    expect(m.players.map((p) => p.trackId)).not.toContain(9);
    const runner = m.players.find((p) => p.trackId === 1)!;
    expect(runner.team).toBe("A");
    expect(runner.topSpeedMs!).toBeCloseTo(4, 0);
    expect(m.players[0]!.trackId).toBe(1);
    expect(m.teams.A.controlShare! + m.teams.B.controlShare!).toBeCloseTo(1);
    expect(m.teams.A.controlShare!).toBeLessThan(0.5);
    expect(m.teams.B.spacingM2!).toBeCloseTo(100);
    expect(m.teams.A.openSpaceM!).toBeGreaterThan(20);
    expect(m.samples.length).toBeGreaterThanOrEqual(4);
    expect(m.samples[0]!.positions).toHaveLength(6);
  });

  it("is empty without a mapping", () => {
    const m = fieldMetrics({ frames, mappings: frames.map(() => null), field, teams });
    expect(m.mappedShare).toBe(0);
    expect(m.players).toEqual([]);
    expect(m.teams.A.spacingM2).toBeNull();
  });
});

describe("top speed and how much ground a pixel covers", () => {
  const run = (res: number | undefined) =>
    // 6 m/s for 3 s, plus a jitter of half a metre every other frame.
    Array.from({ length: 31 }, (_, k) => ({ t: k * 0.1, p: [k * 0.6 + (k % 2 ? 0.5 : 0), 10] as [number, number], ...(res === undefined ? {} : { res }) }));

  it("reads a top speed where the player is seen closely", () => {
    const s = pathStats(smoothPath(run(0.05)));
    expect(s.topSpeedMs).toBeGreaterThan(5);
    expect(s.coarseSec).toBe(0);
  });

  it("reads none where a pixel covers too much ground, but still counts the distance", () => {
    const s = pathStats(smoothPath(run(MAX_SPEED_RES_M * 2)));
    expect(s.topSpeedMs).toBeNull();
    expect(s.coarseSec).toBeCloseTo(3, 5);
    expect(s.distanceM).toBeGreaterThan(12);
  });

  it("measures a pixel's ground from the mapping", () => {
    // 100 m across the frame's 1920 px.
    const H: Mat3 = [100, 0, 0, 0, 56.25, 0, 0, 0, 1];
    expect(groundPerPixel(H, [0.5, 0.5], { width: 1920, height: 1080 })).toBeCloseTo(100 / 1920, 6);
  });
});

describe("identity jumps", () => {
  it("does not turn a track jumping to another player into a sprint", () => {
    // A jog at 1.5 m/s, then the box jumps 6 m onto someone else (as in the 11/9 practice), who jogs on.
    const path = Array.from({ length: 40 }, (_, k) => {
      const t = k * 0.133;
      return { t, p: [10 + 1.5 * t + (k >= 20 ? 6 : 0), 10] as Vec2 };
    });
    expect(splitAtJumps(path)).toHaveLength(2);
    const smoothedAcross = pathStats(smoothPath(path)).topSpeedMs!;
    const s = playerStats(path);
    expect(smoothedAcross).toBeGreaterThan(5);
    expect(s.topSpeedMs!).toBeLessThan(2);
    expect(s.jumps).toBe(1);
    // The jump is not distance run either.
    expect(s.distanceM).toBeLessThan(1.5 * 40 * 0.133);
  });

  it("drops a single-frame bad-box spike without severing the track or counting a jump", () => {
    // Player runs steadily at 4 m/s, with one bad-box frame jumping 10 m away and returning next frame.
    const path = Array.from({ length: 30 }, (_, k) => {
      const t = k * 0.1;
      const p: Vec2 = k === 15 ? [40, 30] : [10 + 4 * t, 10];
      return { t, p };
    });
    expect(dropSinglePointSpikes(path)).toHaveLength(29);
    const s = playerStats(path);
    expect(s.jumps).toBe(0);
    expect(s.topSpeedMs!).toBeCloseTo(4, 0);
    expect(s.distanceM).toBeGreaterThan(10);
    expect(s.distanceM).toBeLessThan(12.5);
  });
});
