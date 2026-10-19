import { describe, expect, it } from "vitest";
import {
  DRAFT_LEAD_SECONDS,
  MIN_CLIP_SECONDS,
  clampRange,
  completeMark,
  draftRange,
  extendRange,
  formatTime,
  parseTime,
} from "./clip-range";

describe("clampRange", () => {
  it("leaves a valid range alone", () => {
    expect(clampRange({ start: 10, end: 20 })).toEqual({ start: 10, end: 20 });
  });

  it("orders swapped endpoints", () => {
    expect(clampRange({ start: 20, end: 10 })).toEqual({ start: 10, end: 20 });
  });

  it("never goes below zero", () => {
    expect(clampRange({ start: -4, end: 8 })).toEqual({ start: 0, end: 8 });
  });

  it("grows a too-short clip to the minimum length", () => {
    expect(clampRange({ start: 10, end: 10.5 })).toEqual({ start: 10, end: 10 + MIN_CLIP_SECONDS });
  });

  it("keeps the minimum length against the start of the film", () => {
    expect(clampRange({ start: 0, end: 0 })).toEqual({ start: 0, end: MIN_CLIP_SECONDS });
  });

  it("clamps to the film duration and keeps the minimum length", () => {
    expect(clampRange({ start: 95, end: 200 }, 100)).toEqual({ start: 95, end: 100 });
    expect(clampRange({ start: 99.5, end: 100 }, 100)).toEqual({ start: 97, end: 100 });
  });

  it("ignores an unknown duration", () => {
    expect(clampRange({ start: 5, end: 9999 }, null)).toEqual({ start: 5, end: 9999 });
  });
});

describe("draftRange", () => {
  it("backs the start up from the comment and ends where the comment ends", () => {
    expect(draftRange(60, 66)).toEqual({ start: 60 - DRAFT_LEAD_SECONDS, end: 66 });
  });

  it("covers the play when the video was paused during the comment", () => {
    expect(draftRange(100, 100)).toEqual({ start: 100 - DRAFT_LEAD_SECONDS, end: 100 });
  });

  it("does not start before the film", () => {
    expect(draftRange(2, 8)).toEqual({ start: 0, end: 8 });
  });

  it("does not end after the film", () => {
    expect(draftRange(98, 130, 100)).toEqual({ start: 92, end: 100 });
  });
});

describe("extendRange", () => {
  it("grows both sides", () => {
    expect(extendRange({ start: 20, end: 30 })).toEqual({ start: 17, end: 33 });
  });

  it("respects the film bounds", () => {
    expect(extendRange({ start: 1, end: 99 }, 100)).toEqual({ start: 0, end: 100 });
  });

  it("accepts a custom amount", () => {
    expect(extendRange({ start: 20, end: 30 }, undefined, 5)).toEqual({ start: 15, end: 35 });
  });
});

describe("completeMark", () => {
  it("builds a range from a marked start and the current time", () => {
    expect(completeMark(40, 52)).toEqual({ start: 40, end: 52 });
  });

  it("falls back to the lead when no start was marked", () => {
    expect(completeMark(null, 52)).toEqual({ start: 52 - DRAFT_LEAD_SECONDS, end: 52 });
  });

  it("handles the end being marked before the start", () => {
    expect(completeMark(52, 40)).toEqual({ start: 40, end: 52 });
  });
});

describe("time formatting", () => {
  it("formats minutes and hours", () => {
    expect(formatTime(0)).toBe("0:00");
    expect(formatTime(83.9)).toBe("1:23");
    expect(formatTime(3725)).toBe("1:02:05");
  });

  it("parses what it formats", () => {
    expect(parseTime("1:23")).toBe(83);
    expect(parseTime("1:02:05")).toBe(3725);
    expect(parseTime("83")).toBe(83);
    expect(parseTime("1:xx")).toBeNull();
    expect(parseTime("")).toBeNull();
  });
});
