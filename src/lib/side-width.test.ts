import { describe, expect, it } from "vitest";
import { clampSideWidth, MIN_VIDEO, parseSideWidth, SIDE_DEFAULT, SIDE_MIN } from "./side-width";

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
