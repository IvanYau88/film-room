import { describe, expect, it } from "vitest";
import { needsPositive } from "./feedback-balance";
import type { ClipMix } from "./types";

const mix = (positive: number, negative: number, coaching: number): ClipMix => ({
  total: positive + negative + coaching,
  positive,
  negative,
  coaching,
  lastFilmedOn: "2026-11-09",
});

describe("needsPositive", () => {
  it("flags three or more critical clips with no positive one", () => {
    expect(needsPositive(mix(0, 2, 1))).toBe(true);
    expect(needsPositive(mix(0, 0, 3))).toBe(true);
    expect(needsPositive(mix(1, 5, 5))).toBe(false);
    expect(needsPositive(mix(0, 1, 1))).toBe(false);
    expect(needsPositive(undefined)).toBe(false);
  });
});
