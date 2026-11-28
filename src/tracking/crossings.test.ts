import { describe, expect, it } from "vitest";
import type { TrackLabel } from "./labels";
import type { TrackingFrame } from "./schema";
import { findCrossings, overlapShare } from "./crossings";

const det = (track_id: number, x: number) => ({ track_id, box: [x, 0.5, 0.02, 0.06] as [number, number, number, number], conf: 0.9 });
const label = (trackId: number, playerId: string): TrackLabel => ({ id: `${trackId}`, trackId, playerId, startT: 0, endT: 100 });

/** Two players walking towards each other along x, passing at t = 1, at 10 frames a second. */
function passing(): TrackingFrame[] {
  const frames: TrackingFrame[] = [];
  for (let k = 0; k <= 20; k++) {
    const t = k / 10;
    frames.push({ t, dets: [det(1, 0.4 + 0.02 * t), det(2, 0.44 - 0.02 * t), det(3, 0.9)] } as TrackingFrame);
  }
  return frames;
}

describe("overlapShare", () => {
  it("is the share of the smaller box covered", () => {
    expect(overlapShare([0, 0, 0.1, 0.1], [0.05, 0, 0.1, 0.1])).toBeCloseTo(0.5);
    expect(overlapShare([0, 0, 0.1, 0.1], [0.02, 0.02, 0.02, 0.02])).toBeCloseTo(1);
    expect(overlapShare([0, 0, 0.1, 0.1], [0.2, 0, 0.1, 0.1])).toBe(0);
  });
});

describe("findCrossings", () => {
  it("finds two named players passing, to check once they are apart", () => {
    const [c, ...rest] = findCrossings(passing(), [label(1, "josh"), label(2, "ryan")]);
    expect(rest).toEqual([]);
    expect(c).toMatchObject({ a: 1, b: 2, playerA: "josh", playerB: "ryan" });
    expect(c!.startT).toBeLessThan(1);
    expect(c!.endT).toBeGreaterThan(1);
    expect(c!.checkT).toBeGreaterThanOrEqual(c!.endT + 0.5);
  });

  it("keeps a crossing with one named player, drops it with none or with a hidden track", () => {
    expect(findCrossings(passing(), [label(1, "josh")])).toHaveLength(1);
    expect(findCrossings(passing(), [])).toEqual([]);
    expect(findCrossings(passing(), [label(1, "josh")], new Set([2]))).toEqual([]);
  });

  it("ignores boxes that only brush", () => {
    // Overlapping in one frame only (0.1 s).
    const frames = Array.from({ length: 20 }, (_, k) => ({ t: k / 10, dets: [det(1, 0.4), det(2, k === 10 ? 0.41 : 0.5)] }) as TrackingFrame);
    expect(findCrossings(frames, [label(1, "josh")])).toEqual([]);
  });
});
