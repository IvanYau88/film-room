import { describe, expect, it } from "vitest";
import { shotIndexAt, shotStarts } from "./shots";

describe("shots", () => {
  it("lists shot starts in YouTube time and finds the shot a time is in", () => {
    const starts = shotStarts([30, 90, 500], [2, 400], 10);
    expect(starts).toEqual([12, 40, 100]);
    expect(shotIndexAt(starts, 0)).toBe(0);
    expect(shotIndexAt(starts, 40)).toBe(1);
    expect(shotIndexAt(starts, 99.9)).toBe(1);
    expect(shotIndexAt(starts, 1000)).toBe(2);
  });
});
