import { describe, expect, it } from "vitest";
import { clampSideWidth, DIVIDER_AND_GAPS, MIN_VIDEO, minSideWidth, parseSideWidth, SIDE_DEFAULT, SIDE_MIN, sideWidthFor, VIDEO_CHROME } from "./side-width";

describe("clampSideWidth", () => {
  it("keeps a width that fits", () => {
    expect(clampSideWidth(450, 1400)).toBe(450);
  });

  it("never goes narrower than the minimum", () => {
    expect(clampSideWidth(100, 1400)).toBe(SIDE_MIN);
  });

  it("leaves the video its minimum width", () => {
    expect(clampSideWidth(900, 1200)).toBe(1200 - MIN_VIDEO);
  });

  it("keeps the minimum column even in a layout too narrow for both", () => {
    expect(clampSideWidth(500, 700)).toBe(SIDE_MIN);
  });

  it("rounds a dragged width to whole pixels", () => {
    expect(clampSideWidth(401.6, 1400)).toBe(402);
  });

  it("falls back to the default for a width that is not a number", () => {
    expect(clampSideWidth(NaN, 1400)).toBe(SIDE_DEFAULT);
  });
});

describe("sideWidthFor", () => {
  // The coach's 2000 x 993 window: a 16:9 video as tall as the window allows.
  const tallest = ((993 - VIDEO_CHROME) * 16) / 9;

  it("keeps the chosen width while the video fits the window's height", () => {
    expect(sideWidthFor(500, 1300, 993)).toBe(500);
  });

  it("on a wide, short window gives the column the room a taller video could not use", () => {
    expect(sideWidthFor(400, 1950, 993)).toBe(Math.round(1950 - DIVIDER_AND_GAPS - tallest));
  });

  it("still lets the coach widen the column past that", () => {
    expect(sideWidthFor(900, 1950, 993)).toBe(900);
  });

  it("uses the chosen width before the layout is measured", () => {
    expect(sideWidthFor(450)).toBe(450);
  });
});

describe("minSideWidth", () => {
  it("is the floor when the video cannot reach the window's height", () => {
    expect(minSideWidth(1200, 993)).toBe(SIDE_MIN);
  });

  it("never leaves the video narrower than its minimum", () => {
    expect(minSideWidth(1500, 400)).toBe(1500 - DIVIDER_AND_GAPS - MIN_VIDEO);
  });
});

describe("parseSideWidth", () => {
  it("reads a stored width", () => {
    expect(parseSideWidth("480")).toBe(480);
  });

  it("uses the default when nothing or junk was stored", () => {
    expect(parseSideWidth(null)).toBe(SIDE_DEFAULT);
    expect(parseSideWidth("wide")).toBe(SIDE_DEFAULT);
    expect(parseSideWidth("-5")).toBe(SIDE_DEFAULT);
  });

  it("raises a stored width below the minimum", () => {
    expect(parseSideWidth("200")).toBe(SIDE_MIN);
  });
});
