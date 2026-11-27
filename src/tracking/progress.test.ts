import { describe, expect, it } from "vitest";
import type { TrackEnds, TrackLabel } from "./labels";
import { namingProgress, nextShotToName } from "./progress";

const track = (trackId: number, firstT: number, lastT: number): TrackEnds => ({
  trackId,
  firstT,
  lastT,
  firstBox: [0, 0, 0.1, 0.1],
  lastBox: [0, 0, 0.1, 0.1],
  team: null,
});
const label = (trackId: number, playerId: string, startT: number, endT: number): TrackLabel => ({ id: `${trackId}${playerId}`, trackId, playerId, startT, endT });

describe("namingProgress", () => {
  // Two shots, 0-60 and 60-100. Tracks 1 and 2 in the first, 3 in the second, 4 hidden.
  const tracks = [track(1, 0, 60), track(2, 10, 40), track(3, 60, 100), track(4, 0, 100)];

  it("counts named and tracked seconds per shot, leaving hidden tracks out", () => {
    const p = namingProgress(tracks, [label(1, "a", 0, 60), label(3, "a", 70, 90), label(4, "b", 0, 100)], [4], [60], [0, 100]);
    expect(p.shots.map((s) => [s.start, s.end, s.namedSec, s.trackedSec])).toEqual([
      [0, 60, 60, 90],
      [60, 100, 20, 40],
    ]);
    expect(p.players).toEqual([{ playerId: "a", namedSec: 80, shots: 2 }]);
    expect(p.namedSec).toBe(80);
    expect(p.trackedSec).toBe(130);
  });

  it("clips a name to its track", () => {
    const p = namingProgress(tracks, [label(2, "a", 0, 100)], [], [60], [0, 100]);
    expect(p.players[0]!.namedSec).toBe(30);
  });
});

describe("nextShotToName", () => {
  it("picks the shot with the most unnamed time, skipping short and finished shots", () => {
    const shots = [
      { start: 0, end: 60, namedSec: 50, trackedSec: 60 }, // 83% named: done
      { start: 60, end: 70, namedSec: 0, trackedSec: 100 }, // 10 s: a turn
      { start: 70, end: 170, namedSec: 100, trackedSec: 600 },
      { start: 170, end: 230, namedSec: 0, trackedSec: 300 },
    ];
    expect(nextShotToName(shots)).toBe(2);
    expect(nextShotToName(shots.slice(0, 2))).toBeNull();
  });
});
