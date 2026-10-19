import { describe, expect, it } from "vitest";
import { assignLanes } from "./lanes";

describe("assignLanes", () => {
  it("keeps non-overlapping clips in one lane", () => {
    const lanes = assignLanes([
      { id: "a", start: 0, end: 10 },
      { id: "b", start: 10, end: 20 },
    ]);
    expect([...lanes.values()]).toEqual([0, 0]);
  });

  it("stacks overlapping clips", () => {
    const lanes = assignLanes([
      { id: "a", start: 0, end: 10 },
      { id: "b", start: 5, end: 15 },
      { id: "c", start: 12, end: 20 },
    ]);
    expect(lanes.get("a")).toBe(0);
    expect(lanes.get("b")).toBe(1);
    expect(lanes.get("c")).toBe(0);
  });

  it("caps the number of lanes", () => {
    const spans = Array.from({ length: 6 }, (_, i) => ({ id: String(i), start: 0, end: 10 }));
    expect(Math.max(...assignLanes(spans, 3).values())).toBe(2);
  });
});
