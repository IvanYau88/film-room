import { describe, expect, it } from "vitest";
import { FIELDS, type FrameMapping, type Mat3, type Vec2 } from "./field";
import { fieldMetrics, hullArea, pathStats, smoothPath, spaceControl } from "./field-metrics";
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
