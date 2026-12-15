import { describe, expect, it } from "vitest";
import type { TrackLabel } from "./labels";
import { applyClears, crossingsByTrack, exclusiveNameAtCrossing, lastHandOver } from "./name-guard";

const label = (trackId: number, playerId: string, startT: number, endT: number): TrackLabel => ({
  id: `${trackId}:${startT}`,
  trackId,
  playerId,
  startT,
  endT,
});

describe("lastHandOver", () => {
  const byTrack = crossingsByTrack([
    { a: 2, b: 5, startT: 4, endT: 5 },
    { a: 1, b: 2, startT: 8, endT: 9 },
    { a: 2, b: 6, startT: 12, endT: 13 },
  ]);
  it("blames the last crossing with the box that now has the name", () => {
    expect(lastHandOver(byTrack, 2, 1, 0, 20)).toEqual({ t: 8, withPartner: true });
  });
  it("falls back to the last crossing with anyone, and to none", () => {
    expect(lastHandOver(byTrack, 2, 9, 0, 20)).toEqual({ t: 12, withPartner: false });
    expect(lastHandOver(byTrack, 2, 9, 0, 3)).toBeNull();
  });
  it("only looks while the name was on the box", () => {
    expect(lastHandOver(byTrack, 2, 1, 10, 20)).toEqual({ t: 12, withPartner: false });
  });
});

describe("exclusiveNameAtCrossing", () => {
  it("splits both names at the crossing where the two boxes traded people", () => {
    // Track 2 was named x from 0 to 30; the coach names track 1 (from 0) as x at 15, after the two crossed at 8.
    const byTrack = crossingsByTrack([{ a: 1, b: 2, startT: 8, endT: 9 }]);
    const { range, clears } = exclusiveNameAtCrossing([label(2, "x", 0, 30)], new Set(), 1, "x", { startT: 0, endT: 20 }, 15, byTrack);
    expect(range).toEqual({ startT: 8, endT: 20 });
    expect(clears).toEqual([{ trackId: 2, startT: 8, endT: 30 }]);
  });
  it("clears the other box from its last crossing with anyone when it never met this one", () => {
    const byTrack = crossingsByTrack([{ a: 2, b: 7, startT: 3, endT: 4 }]);
    const { range, clears } = exclusiveNameAtCrossing([label(2, "x", 0, 30)], new Set(), 1, "x", { startT: 6, endT: 20 }, 15, byTrack);
    expect(range).toEqual({ startT: 6, endT: 20 });
    expect(clears).toEqual([{ trackId: 2, startT: 3, endT: 30 }]);
  });
  it("clears as the app does with no crossing to blame", () => {
    const { clears } = exclusiveNameAtCrossing([label(2, "x", 0, 30)], new Set(), 1, "x", { startT: 6, endT: 20 }, 15, new Map());
    expect(clears).toEqual([{ trackId: 2, startT: 6, endT: 20 }]);
  });
  it("stops the new name short of a clash away from the coach's moment, as the app does", () => {
    const byTrack = crossingsByTrack([{ a: 1, b: 2, startT: 8, endT: 9 }]);
    const { range, clears } = exclusiveNameAtCrossing([label(2, "x", 12, 30)], new Set(), 1, "x", { startT: 0, endT: 20 }, 3, byTrack);
    expect(range).toEqual({ startT: 0, endT: 12 });
    expect(clears).toEqual([]);
  });
});

describe("applyClears", () => {
  it("cuts the player's names and splits a cleared middle", () => {
    const out = applyClears([label(2, "x", 0, 30), label(3, "y", 0, 30)], [{ trackId: 2, startT: 10, endT: 20 }], "x");
    expect(out.map((l) => [l.trackId, l.playerId, l.startT, l.endT])).toEqual([
      [2, "x", 0, 10],
      [2, "x", 20, 30],
      [3, "y", 0, 30],
    ]);
    expect(new Set(out.map((l) => l.id)).size).toBe(3);
  });
});
