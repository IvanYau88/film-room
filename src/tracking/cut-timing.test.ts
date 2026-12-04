import { describe, expect, it } from "vitest";
import type { Vec2 } from "./field";
import { approachVelocity, cutTiming, positionAt, shifted, type TimedPoint } from "./cut-timing";
import type { Team } from "./field-metrics";

/** A path sampled every 0.1 s from `from` to `to` seconds. */
function path(from: number, to: number, at: (t: number) => Vec2): TimedPoint[] {
  const out: TimedPoint[] = [];
  for (let k = Math.round(from * 10); k <= Math.round(to * 10); k++) out.push({ t: k / 10, p: at(k / 10) });
  return out;
}

const T0 = 5;
/** Stands at (50, 20), then from T0 runs +x at 6 m/s for a second and stops at (56, 20). */
const cutter = path(0, 12, (t) => [50 + 6 * Math.min(Math.max(t - T0, 0), 1), 20]);
/** The mark, standing 2 m off the cutter's start. */
const marker = path(0, 12, () => [50, 22]);

describe("positionAt", () => {
  it("interpolates inside a piece and gives nothing outside", () => {
    const pieces = [path(0, 1, (t) => [t * 10, 0])];
    expect(positionAt(pieces, 0.55)![0]).toBeCloseTo(5.5);
    expect(positionAt(pieces, 1.5)).toBeNull();
    expect(positionAt(undefined, 0)).toBeNull();
  });
});

describe("shifted", () => {
  const track = (t: number): Vec2 => [Math.max(t - 5, 0) * 6, 0];
  it("plays the move sooner from where the player was, for an earlier start", () => {
    const early = shifted(track, 5, -1, [0, 0]);
    expect(early(4)).toEqual([0, 0]);
    expect(early(4.5)).toEqual([3, 0]);
  });
  it("keeps the approach velocity until the late start, then runs the move from there", () => {
    const late = shifted(track, 5, 1, [1, 0]);
    expect(late(5.5)).toEqual([0.5, 0]);
    expect(late(6)).toEqual([1, 0]);
    expect(late(6.5)).toEqual([4, 0]);
  });
  it("averages the velocity before the start", () => {
    expect(approachVelocity((t) => [t * 2, 0], 5, 1)).toEqual([2, 0]);
    expect(approachVelocity(() => null, 5, 1)).toEqual([0, 0]);
  });
});

describe("cutTiming", () => {
  const teams = new Map<number, Team | null>([
    [1, "A"],
    [2, "B"],
    [3, "B"],
  ]);

  it("needs the cutter's team and an opponent", () => {
    const paths = new Map([[1, [cutter]]]);
    expect(cutTiming({ trackId: 1, startT: T0, paths, teams })).toBeNull();
    expect(cutTiming({ trackId: 1, startT: T0, paths: new Map([[1, [cutter]], [2, [marker]]]), teams: new Map() })).toBeNull();
  });

  it("is on time when going earlier or later would not have opened the player more", () => {
    const t = cutTiming({ trackId: 1, startT: T0, paths: new Map([[1, [cutter]], [2, [marker]]]), teams })!;
    expect(t.grade).toBe("on-time");
    expect(t.markerTrackId).toBe(2);
    expect(t.bestShiftSec).toBe(0);
  });

  it("is late when a help defender closes the space the cutter arrives in", () => {
    // Off to the side until 6.5 s, then steps into the spot the cut ends at: open there 6.0-6.5 only.
    const help = path(0, 12, (t) => (t <= 6.5 ? [57, 40] : t >= 6.6 ? [57, 21] : [57, 40 - 190 * (t - 6.5)]));
    const t = cutTiming({ trackId: 1, startT: T0, paths: new Map([[1, [cutter]], [2, [marker]], [3, [help]]]), teams })!;
    expect(t.markerTrackId).toBe(2);
    expect(t.grade).toBe("late");
    expect(t.bestShiftSec).toBeLessThan(0);
    expect(t.score).toBeLessThan(0);
  });
});
