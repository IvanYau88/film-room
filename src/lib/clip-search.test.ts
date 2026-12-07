import { describe, expect, it } from "vitest";
import { clipMatches } from "./clip-search";

const clip = { note: "Face the thrower on the mark", film: { title: "Practice", filmedOn: "2026-11-09" } };

describe("clipMatches", () => {
  it("matches every word in the note or the film", () => {
    expect(clipMatches(clip, "")).toBe(true);
    expect(clipMatches(clip, "mark")).toBe(true);
    expect(clipMatches(clip, "THROWER practice")).toBe(true);
    expect(clipMatches(clip, "huck")).toBe(false);
    expect(clipMatches(clip, "mark huck")).toBe(false);
  });

  it("matches the film's shown date", () => {
    expect(clipMatches(clip, "nov 9")).toBe(true);
    expect(clipMatches(clip, "monday")).toBe(true);
    expect(clipMatches(clip, "dec")).toBe(false);
  });
});
