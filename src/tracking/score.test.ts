import { describe, expect, it } from "vitest";
import type { TrackEnds, TrackLabel } from "./labels";
import { scoreTracking } from "./score";

const label = (trackId: number, playerId: string, startT: number, endT: number): TrackLabel => ({
  id: `${trackId}-${playerId}-${startT}`,
  trackId,
  playerId,
  startT,
  endT,
});
const ends = (trackId: number, firstT: number, lastT: number): TrackEnds => ({
  trackId,
  firstT,
  lastT,
  firstBox: [0, 0, 0.1, 0.1],
  lastBox: [0, 0, 0.1, 0.1],
  team: null,
});

describe("scoreTracking", () => {
  it("counts a player named on several tracks as breaks, and the gaps between them against coverage", () => {
    // Ann on track 1 for 0-20 s, then track 4 for 25-60 s: one break, 5 s of 60 without a box.
    const s = scoreTracking([label(1, "ann", 0, 20), label(4, "ann", 25, 60)], [ends(1, 0, 20), ends(4, 25, 60)]);
    expect(s.players).toEqual([{ playerId: "ann", tracks: 2, breaks: 1, namedSec: 55, spanSec: 60, coverage: 55 / 60 }]);
    expect(s.breaksPerPlayerMinute).toBeCloseTo(1, 9);
    expect(s.swaps).toEqual([]);
  });

  it("finds a track carrying two players' names (an identity swap)", () => {
    const s = scoreTracking([label(2, "ann", 0, 10), label(2, "bo", 10, 30), label(3, "bo", 0, 9)]);
    expect(s.swaps).toEqual([{ trackId: 2, playerIds: ["ann", "bo"] }]);
    expect(s.players.find((p) => p.playerId === "bo")!.breaks).toBe(1);
  });

  it("clips labels to their track's life and leaves hidden tracks out", () => {
    const s = scoreTracking([label(1, "ann", 0, 999), label(9, "ann", 0, 5)], [ends(1, 10, 40)], new Set([9]));
    expect(s.players[0]).toMatchObject({ tracks: 1, breaks: 0, namedSec: 30, spanSec: 30, coverage: 1 });
  });

  it("has nothing to say without names", () => {
    expect(scoreTracking([])).toEqual({ players: [], swaps: [], breaksPerPlayerMinute: null, coverage: null });
  });
});
