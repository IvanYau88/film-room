/**
 * Width of the review screen's right-hand column (beside the video, theater mode off), in CSS pixels.
 * The coach drags it; the video keeps at least `MIN_VIDEO` so it never shrinks to a stamp.
 */
export const SIDE_DEFAULT = 400;
export const SIDE_MIN = 320;
export const MIN_VIDEO = 560;
/** One arrow-key press on the divider. */
export const SIDE_STEP = 24;

/** The width to use for `want` in a layout `layoutWidth` wide (video, divider and column together). */
export function clampSideWidth(want: number, layoutWidth?: number): number {
  const max = layoutWidth === undefined ? Infinity : Math.max(SIDE_MIN, layoutWidth - MIN_VIDEO);
  if (!Number.isFinite(want)) return Math.min(SIDE_DEFAULT, max);
  return Math.round(Math.min(Math.max(want, SIDE_MIN), max));
}

/** A stored width, or the default when nothing usable was stored. */
export function parseSideWidth(raw: string | null): number {
  const n = raw === null ? NaN : Number(raw);
  return Number.isFinite(n) && n > 0 ? clampSideWidth(n) : SIDE_DEFAULT;
}
