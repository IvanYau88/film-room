/**
 * The pen layer: strokes the coach draws over a clip, timed on the video clock.
 *
 * Points are fractions of the player's 16:9 picture area, the box YouTube draws the video in. That is
 * the video frame for 16:9 film, and footage of another shape sits letterboxed in the same place inside
 * it at every size, so a stroke lines up with the picture on any screen.
 *
 * A stroke drawn while the video plays is replayed as it was drawn: each point appears at the video time
 * it was drawn at, and the whole stroke stays a moment after its last point before fading. A stroke
 * drawn on a paused frame is a freeze-frame annotation: replay pauses on that frame for a few seconds to
 * show it (`dueFreeze`), and it fades soon after playback moves on.
 */

/** A ring is stored as its centre and a point on its edge; an arrow and an area as the line drawn. */
export const PEN_TOOLS = ["pen", "highlighter", "ring", "arrow", "area"] as const;
export type PenTool = (typeof PEN_TOOLS)[number];

/** Bright enough to read over grass, sky and both teams' jerseys. */
export const PEN_COLORS = {
  yellow: "#ffd60a",
  red: "#ff3b30",
  blue: "#3ec5ff",
  white: "#ffffff",
} as const;
export type PenColor = keyof typeof PEN_COLORS;
export const PEN_COLOR_NAMES = Object.keys(PEN_COLORS) as [PenColor, ...PenColor[]];

/** [x, y, dt]: x and y in 0..1 across the picture, dt video seconds after the stroke's start (0 throughout for a paused frame). */
export type StrokePoint = [number, number, number];

export interface Stroke {
  /** Made by the browser that drew it, so saving it again is harmless. */
  id: string;
  tool: PenTool;
  color: PenColor;
  /** Video time of the first point. */
  atSec: number;
  /** Drawn on a paused frame: replay pauses there to show it. */
  frozen: boolean;
  points: StrokePoint[];
}

/** One stroke can carry this many points; a longer line continues as a new stroke. */
export const MAX_STROKE_POINTS = 2000;
/** Strokes one clip can carry. */
export const MAX_CLIP_STROKES = 300;

/** A live stroke stays this long (video seconds) after its last point, then fades. */
export const LIVE_HOLD_SEC = 2;
/** A freeze-frame stroke stays this long after playback moves past its frame, then fades. */
export const FROZEN_HOLD_SEC = 0.6;
export const FADE_SEC = 0.5;
/** A paused or seeked player can land a hair before the frame a stroke was drawn on. */
export const FRAME_TOLERANCE_SEC = 0.05;

const lastDt = (s: Stroke) => s.points[s.points.length - 1]?.[2] ?? 0;

/**
 * How a stroke looks at video time `nowSec`: how many of its points are drawn and how opaque it is, or
 * null when it is not on screen.
 */
export function strokeAt(stroke: Stroke, nowSec: number): { count: number; alpha: number } | null {
  if (nowSec < stroke.atSec - FRAME_TOLERANCE_SEC) return null;
  const since = nowSec - stroke.atSec;
  let count = stroke.points.length;
  if (!stroke.frozen) {
    while (count > 1 && stroke.points[count - 1]![2] > since + 1e-6) count--;
  }
  const hold = stroke.frozen ? FROZEN_HOLD_SEC : lastDt(stroke) + LIVE_HOLD_SEC;
  const alpha = Math.min(1, 1 - (since - hold) / FADE_SEC);
  return alpha > 1e-6 ? { count, alpha } : null;
}

export interface Freeze {
  atSec: number;
  /** How long replay holds the frame. */
  seconds: number;
}

/** Freeze-frame strokes on the same frame share one pause. */
const SAME_FRAME_SEC = 0.05;

/** Long enough to take in a drawing, a little longer for a busier one. */
export const freezeSeconds = (strokeCount: number) => Math.min(6, 2.5 + 0.5 * strokeCount);

/** The pauses replay makes, one per frame that has freeze-frame strokes, in time order. */
export function freezesOf(strokes: Stroke[]): Freeze[] {
  const times = strokes
    .filter((s) => s.frozen)
    .map((s) => s.atSec)
    .sort((a, b) => a - b);
  const groups: { atSec: number; count: number }[] = [];
  for (const t of times) {
    const last = groups[groups.length - 1];
    if (last && t - last.atSec <= SAME_FRAME_SEC) last.count++;
    else groups.push({ atSec: t, count: 1 });
  }
  return groups.map((g) => ({ atSec: g.atSec, seconds: freezeSeconds(g.count) }));
}

/** Playback this soon past a freeze's frame still stops for it (the clock is read every animation frame). */
export const FREEZE_WINDOW_SEC = 0.4;

/**
 * The freeze to make now, while playing at `nowSec`, if any. `shown` holds the frames already shown
 * in this pass; `rearm` takes a frame out again once playback is back before it.
 */
export function dueFreeze(freezes: Freeze[], nowSec: number, shown: ReadonlySet<number>): Freeze | null {
  const isShown = (f: Freeze) => [...shown].some((t) => Math.abs(t - f.atSec) <= SAME_FRAME_SEC);
  return (
    freezes.find(
      (f) => nowSec >= f.atSec - FRAME_TOLERANCE_SEC && nowSec <= f.atSec + FREEZE_WINDOW_SEC && !isShown(f),
    ) ?? null
  );
}

/** Forget frames that playback is back before, so the next pass over them pauses again. */
export function rearm(shown: Set<number>, nowSec: number): void {
  for (const t of shown) if (nowSec < t - FRAME_TOLERANCE_SEC) shown.delete(t);
}

/** A random v4 uuid for a new stroke; `crypto.randomUUID` alone needs https, and a phone on the LAN may not have it. */
export function newStrokeId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const hex = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** A point is kept only once the pen has moved this far (fraction of the picture width) from the last one. */
export const MIN_POINT_GAP = 0.002;

const round = (v: number, places: number) => {
  const f = 10 ** places;
  return Math.round(v * f) / f;
};
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** A point as stored: inside the picture, rounded to well under a pixel. */
export function makePoint(x: number, y: number, dt: number): StrokePoint {
  return [round(clamp01(x), 4), round(clamp01(y), 4), round(Math.max(0, dt), 3)];
}

/** An arrow or area smaller than this (fraction of the picture width) is a stray tap, not a drawing. */
const MIN_SHAPE_SIZE = 0.01;

/** Whether a finished stroke shows something: an arrow needs a length and an area an inside. */
export function isDrawing({ tool, points }: Stroke): boolean {
  if (!isOneShape(tool)) return true;
  const first = points[0]!;
  return points.length >= (tool === "area" ? 3 : 2) && points.some((p) => distance(first, p) >= MIN_SHAPE_SIZE);
}

/** Between two points, as a fraction of the picture width. */
const distance = (a: StrokePoint, b: StrokePoint, aspect = 16 / 9) => Math.hypot(b[0] - a[0], (b[1] - a[1]) / aspect);

/** An arrow or area is one shape: carried on as a second stroke, it would get two heads or two halves. */
const isOneShape = (tool: PenTool) => tool === "arrow" || tool === "area";

/**
 * Add the pen's latest point to the stroke being drawn. A ring keeps its centre and its edge. An arrow or area
 * with no room left moves its last point, so it still ends where the pen is.
 */
export function addPoint({ tool, points }: Stroke, point: StrokePoint) {
  if (tool === "ring") points[1] = point;
  else if (isOneShape(tool) && points.length >= MAX_STROKE_POINTS) points[points.length - 1] = point;
  else points.push(point);
}

/** Whether a line is so long that it has to carry on as a new stroke. */
export const mustSplit = ({ tool, points }: Stroke) => !isOneShape(tool) && points.length >= MAX_STROKE_POINTS;

/** Whether a new point is far enough from the last one to keep. */
export function farEnough(last: StrokePoint | undefined, x: number, y: number, aspect = 16 / 9): boolean {
  if (!last) return true;
  return distance(last, [x, y, 0], aspect) >= MIN_POINT_GAP;
}
