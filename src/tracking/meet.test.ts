import { describe, expect, it } from "vitest";
import type { TrackEnds } from "./labels";
import { lookGroups } from "./meet";

const at = (trackId: number, look: number[], firstT = trackId * 30): TrackEnds => ({
  trackId,
  firstT,
  lastT: firstT + 20,
  firstBox: [0.4, 0.4, 0.05, 0.1],
  lastBox: [0.4, 0.4, 0.05, 0.1],
  look,
  team: null,
});

describe("lookGroups", () => {
  it("groups alike looks and shows each group's most typical tracks, the biggest group first", () => {
    const tracks = [at(1, [0, 0]), at(2, [0.1, 0]), at(3, [0.3, 0]), at(4, [10, 10]), at(5, [10.1, 10]), at(6, [10.4, 10]), at(7, [10.2, 10])];
    expect(lookGroups(tracks, 2, 2).map((g) => g.map((t) => t.trackId))).toEqual([
      [7, 5],
      [2, 1],
    ]);
  });
  it("leaves out a track on screen with a more typical one of its group", () => {
    const tracks = [at(1, [0, 0], 0), at(2, [0.1, 0], 10), at(3, [0.3, 0], 100)];
    expect(lookGroups(tracks, 1, 3).map((g) => g.map((t) => t.trackId))).toEqual([[2, 3]]);
  });
});
