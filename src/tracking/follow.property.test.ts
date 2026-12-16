import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { cropTransform, EMBED_SCALE, FULL_FRAME, stageUiScale, zoomCropAt, type Crop } from "./follow";

// Property test for a bug fixed in zooming the video (99a648a): the stage is laid out EMBED_SCALE times larger
// for a sharp picture and scaled down by its transform, so at 1.3x an 11 px name tag showed at about 5 px.

/** Where the coach has scrolled to: any run of wheel steps in and out, each around some point of the view. */
const zoomed = fc
  .array(fc.tuple(fc.double({ min: 0.5, max: 2, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true })), { maxLength: 12 })
  .map((steps) => steps.reduce<Crop>((crop, [factor, x, y]) => zoomCropAt(crop, [x, y], factor), FULL_FRAME));

describe("name tags, mark dots and box borders on a zoomed stage", () => {
  it("keep their size on screen at any zoom", () => {
    fc.assert(
      fc.property(zoomed, (crop) => {
        const fit = 1 / EMBED_SCALE;
        const stageScale = Number(/^scale\(([^)]+)\)/.exec(cropTransform(crop, fit))![1]);
        expect(stageScale * stageUiScale(crop, fit)).toBeCloseTo(1, 9);
      }),
    );
  });
});
