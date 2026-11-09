import { describe, expect, it } from "vitest";
import { labelAt, planLabel, type TrackLabel } from "./labels";

const label = (id: string, trackId: number, playerId: string, startT: number, endT: number): TrackLabel => ({
  id,
  trackId,
  playerId,
  startT,
  endT,
});

describe("labelAt", () => {
  it("finds the label covering a time on that track only", () => {
    const labels = [label("a", 1, "josh", 0, 10), label("b", 1, "ryan", 10.5, 20), label("c", 2, "ivan", 0, 20)];
    expect(labelAt(labels, 1, 5)?.playerId).toBe("josh");
    expect(labelAt(labels, 1, 15)?.playerId).toBe("ryan");
    expect(labelAt(labels, 1, 10.2)).toBeUndefined();
    expect(labelAt(labels, 3, 5)).toBeUndefined();
  });
});

describe("planLabel", () => {
  it("adds a label to an unlabelled track", () => {
    expect(planLabel([], { startT: 2, endT: 9 }, "josh")).toEqual({
      remove: [],
      update: [],
      add: [{ startT: 2, endT: 9, playerId: "josh" }],
    });
  });

  it("replaces a label it covers and trims ones it overlaps", () => {
    const existing = [label("a", 1, "josh", 0, 4), label("b", 1, "ryan", 4.5, 6), label("c", 1, "ivan", 7, 12)];
    expect(planLabel(existing, { startT: 3, endT: 8 }, "noah")).toEqual({
      remove: ["b"],
      update: [
        { id: "a", startT: 0, endT: 3 },
        { id: "c", startT: 8, endT: 12 },
      ],
      add: [{ startT: 3, endT: 8, playerId: "noah" }],
    });
  });

  it("splits a label to fix a swap in the middle, and clears without adding", () => {
    const existing = [label("a", 1, "josh", 0, 20)];
    expect(planLabel(existing, { startT: 8, endT: 12 }, null)).toEqual({
      remove: [],
      update: [{ id: "a", startT: 0, endT: 8 }],
      add: [{ startT: 12, endT: 20, playerId: "josh" }],
    });
  });

  it("drops leftovers too short to matter", () => {
    const existing = [label("a", 1, "josh", 2.02, 9.99)];
    expect(planLabel(existing, { startT: 2.04, endT: 9.98 }, "ryan").remove).toEqual(["a"]);
  });
});
