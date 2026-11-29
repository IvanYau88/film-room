import { describe, expect, it } from "vitest";
import type { TrackLabel } from "./labels";
import { likelySwaps } from "./swaps";

const label = (trackId: number, playerId: string, startT: number, endT: number): TrackLabel => ({ id: `${trackId}-${startT}`, trackId, playerId, startT, endT });
const check = { a: 1, b: 2, start_t: 10, end_t: 11, ratio: 0.4 };

describe("likelySwaps", () => {
  it("lists a crossing that looks swapped while the names run straight through", () => {
    const s = likelySwaps([check], [label(1, "ana", 0, 30), label(2, "bo", 0, 30)]);
    expect(s).toEqual([{ a: 1, b: 2, playerA: "ana", playerB: "bo", startT: 10, endT: 11, checkT: 11.5, ratio: 0.4 }]);
  });

  it("leaves out crossings the coach already fixed, with nothing named, or with a hidden track", () => {
    const fixed = [label(1, "ana", 0, 11.2), label(1, "bo", 11.2, 30), label(2, "bo", 0, 11.2), label(2, "ana", 11.2, 30)];
    expect(likelySwaps([check], fixed)).toEqual([]);
    expect(likelySwaps([check], [])).toEqual([]);
    expect(likelySwaps([check], [label(1, "ana", 0, 30)], new Set([2]))).toEqual([]);
  });

  it("puts the surest first", () => {
    const labels = [label(1, "ana", 0, 100), label(2, "bo", 0, 100)];
    const s = likelySwaps([check, { ...check, start_t: 50, end_t: 51, ratio: 0.2 }], labels);
    expect(s.map((x) => x.ratio)).toEqual([0.2, 0.4]);
  });
});
