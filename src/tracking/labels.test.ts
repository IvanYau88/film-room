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
    const labels = [label("a", 1, "joel", 0, 10), label("b", 1, "rory", 10.5, 20), label("c", 2, "ilan", 0, 20)];
    expect(labelAt(labels, 1, 5)?.playerId).toBe("joel");
    expect(labelAt(labels, 1, 15)?.playerId).toBe("rory");
    expect(labelAt(labels, 1, 10.2)).toBeUndefined();
    expect(labelAt(labels, 3, 5)).toBeUndefined();
  });
});

describe("planLabel", () => {
  it("adds a label to an unlabelled track", () => {
    expect(planLabel([], { startT: 2, endT: 9 }, "joel")).toEqual({
      remove: [],
      update: [],
      add: [{ startT: 2, endT: 9, playerId: "joel" }],
    });
  });

  it("replaces a label it covers and trims ones it overlaps", () => {
    const existing = [label("a", 1, "joel", 0, 4), label("b", 1, "rory", 4.5, 6), label("c", 1, "ilan", 7, 12)];
    expect(planLabel(existing, { startT: 3, endT: 8 }, "nolan")).toEqual({
      remove: ["b"],
      update: [
        { id: "a", startT: 0, endT: 3 },
        { id: "c", startT: 8, endT: 12 },
      ],
      add: [{ startT: 3, endT: 8, playerId: "nolan" }],
    });
  });

  it("splits a label to fix a swap in the middle, and clears without adding", () => {
    const existing = [label("a", 1, "joel", 0, 20)];
    expect(planLabel(existing, { startT: 8, endT: 12 }, null)).toEqual({
      remove: [],
      update: [{ id: "a", startT: 0, endT: 8 }],
      add: [{ startT: 12, endT: 20, playerId: "joel" }],
    });
  });

  it("drops leftovers too short to matter", () => {
    const existing = [label("a", 1, "joel", 2.02, 9.99)];
    expect(planLabel(existing, { startT: 2.04, endT: 9.98 }, "rory").remove).toEqual(["a"]);
  });
});
