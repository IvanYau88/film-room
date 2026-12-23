/**
 * Width of the review screen's right-hand column (beside the video, theater mode off), in CSS pixels.
 * The coach drags it; the video keeps at least `MIN_VIDEO` so it never shrinks to a stamp.
 */
export const SIDE_DEFAULT = 420;
export const SIDE_MIN = 320;
export const MIN_VIDEO = 560;
/** One arrow-key press on the divider. */
export const SIDE_STEP = 24;
/** The divider, and the space either side of the video. */
export const DIVIDER_AND_GAPS = 44;
/** Window height taken by everything stacked with the video: the top bar, the film's title, the buttons and the timeline. */
export const VIDEO_CHROME = 330;

/** The width to use for `want` in a layout `layoutWidth` wide (video, divider and column together). */
export function clampSideWidth(want: number, layoutWidth?: number): number {
  const max = layoutWidth === undefined ? Infinity : Math.max(SIDE_MIN, layoutWidth - MIN_VIDEO);
  if (!Number.isFinite(want)) return Math.min(SIDE_DEFAULT, max);
  return Math.round(Math.min(Math.max(want, SIDE_MIN), max));
}

/**
 * The width to show: the coach's `want`, but on a wide, short window the video is held to the window's height
 * (like YouTube) and the column takes the room the video cannot use, so the layout fills the window.
 */
export function sideWidthFor(want: number, layoutWidth?: number, viewportHeight?: number): number {
  return clampSideWidth(Math.max(clampSideWidth(want, layoutWidth), minSideWidth(layoutWidth, viewportHeight)), layoutWidth);
}

/** The narrowest the column can be before the video would grow taller than the window. */
export function minSideWidth(layoutWidth?: number, viewportHeight?: number): number {
  if (layoutWidth === undefined || viewportHeight === undefined) return SIDE_MIN;
  const tallestVideo = Math.max(MIN_VIDEO, ((viewportHeight - VIDEO_CHROME) * 16) / 9);
  return clampSideWidth(Math.max(SIDE_MIN, layoutWidth - DIVIDER_AND_GAPS - tallestVideo), layoutWidth);
}

/** A stored width, or the default when nothing usable was stored. */
export function parseSideWidth(raw: string | null): number {
  const n = raw === null ? NaN : Number(raw);
  return Number.isFinite(n) && n > 0 ? clampSideWidth(n) : SIDE_DEFAULT;
}
