import { describe, expect, it } from "vitest";
import type { TrackEnds, TrackLabel } from "./labels";
import { namingProgress, nextShotToName, type ShotProgress } from "./progress";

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

  it("finds the moment in each shot with the most unnamed people", () => {
    // Shot 0-60: track 1 named all along; 2 unnamed 10-40; 5 named 0-20 then unnamed to 50; 6 unnamed 30-35.
    const ts = [track(1, 0, 60), track(2, 10, 40), track(5, 0, 50), track(6, 30, 35), track(3, 60, 100)];
    const p = namingProgress(ts, [label(1, "a", 0, 60), label(5, "b", 0, 20), label(3, "c", 60, 100)], [], [60], [0, 100]);
    // 2, 5 and 6 overlap from 30 to 35: pause a second in.
    expect(p.shots[0]!.busiest).toEqual({ t: 31, unnamed: 3 });
    expect(p.shots[1]!.busiest).toBeNull();
  });

  it("skips the first seconds after a cut and hidden tracks", () => {
    const ts = [track(1, 60, 62), track(2, 64, 70), track(3, 64, 90)];
    const p = namingProgress(ts, [], [3], [60], [0, 100]);
    expect(p.shots[1]!.busiest).toEqual({ t: 65, unnamed: 1 });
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
    ].map((s): ShotProgress => ({ ...s, busiest: null }));
    expect(nextShotToName(shots)).toBe(2);
    expect(nextShotToName(shots.slice(0, 2))).toBeNull();
    // Only shots from 150 s on (a section).
    expect(nextShotToName(shots, 0.8, (s) => s.start >= 150)).toBe(3);
  });
});
