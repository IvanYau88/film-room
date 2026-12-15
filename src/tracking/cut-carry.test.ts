import { describe, expect, it } from "vitest";
import { cutCarryPicks } from "./cut-carry";
import type { Box, Suggestion, TrackEnds } from "./labels";

const box: Box = [0.5, 0.5, 0.02, 0.05];
const track = (trackId: number, firstT: number): TrackEnds => ({ trackId, firstT, lastT: firstT + 20, firstBox: box, lastBox: box, team: null });
const sure = (playerId: string, confidence: number): Suggestion => ({ playerId, fromTrackId: 0, confidence });

describe("cutCarryPicks", () => {
  const tracks = [track(1, 100.5), track(2, 101), track(3, 104), track(4, 99), track(5, 100.2), track(6, 100.1)];
  const suggestions = new Map<number, Suggestion>([
    [1, sure("a", 0.95)],
    [2, sure("b", 0.99)],
    [3, sure("c", 0.99)],
    [4, sure("d", 0.99)],
    [5, { ...sure("e", 0.6), alternative: sure("f", 0.35) }],
    [6, sure("g", 0.5)],
  ]);

  it("offers sure single names on tracks starting just after the cut, surest first", () => {
    const picks = cutCarryPicks(100, tracks, suggestions, new Set());
    expect(picks.map((p) => p.trackId)).toEqual([2, 1]);
  });

  it("leaves out skipped tracks and keeps to the limit", () => {
    expect(cutCarryPicks(100, tracks, suggestions, new Set([2])).map((p) => p.trackId)).toEqual([1]);
    expect(cutCarryPicks(100, tracks, suggestions, new Set(), { windowSec: 5, minConfidence: 0.9, maxPicks: 1 }).map((p) => p.trackId)).toEqual([2]);
  });
});
