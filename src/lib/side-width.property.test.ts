import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { clampSideWidth, DIVIDER_AND_GAPS, MIN_VIDEO, SIDE_MIN, sideWidthFor, VIDEO_CHROME } from "./side-width";

// Property tests for the review screen's side column: the rules the layout fix set, for any window.

const want = fc.oneof(fc.double({ min: -500, max: 5000, noNaN: true }), fc.constantFrom(NaN, Infinity, -Infinity));
const layout = fc.integer({ min: 320, max: 4000 });
const height = fc.integer({ min: 300, max: 2400 });

describe("the column beside the video", () => {
  // 5d86a90, kept by 20b7947: the coach drags the column wider; the video keeps at least 560 px so it never
  // shrinks to a stamp.
  it("is never narrower than its minimum, and never leaves the video under 560 px where the window has room", () => {
    fc.assert(
      fc.property(want, layout, fc.option(height), (w, width, vh) => {
        for (const side of [clampSideWidth(w, width), sideWidthFor(w, width, vh ?? undefined)]) {
          expect(Number.isInteger(side)).toBe(true);
          expect(side).toBeGreaterThanOrEqual(SIDE_MIN);
          if (width >= SIDE_MIN + MIN_VIDEO) expect(width - side).toBeGreaterThanOrEqual(MIN_VIDEO);
          else expect(side).toBe(SIDE_MIN);
        }
      }),
    );
  });

  // 20b7947: on a wide, short window the video is held to the window's height and the column takes the room the
  // video cannot use, so the title, the video and the buttons under it stay in view.
  it("takes the room a video as tall as the window cannot use, and never less than the coach asked for", () => {
    fc.assert(
      fc.property(want, layout, height, (w, width, vh) => {
        const side = sideWidthFor(w, width, vh);
        const tallestVideo = Math.max(MIN_VIDEO, ((vh - VIDEO_CHROME) * 16) / 9);
        expect(width - DIVIDER_AND_GAPS - side).toBeLessThanOrEqual(Math.max(tallestVideo, MIN_VIDEO - DIVIDER_AND_GAPS) + 0.5);
        expect(side).toBeGreaterThanOrEqual(clampSideWidth(w, width));
      }),
    );
  });
});
