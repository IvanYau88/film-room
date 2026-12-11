import type { Box } from "./labels";
import type { OverlayFrame } from "./types";

/**
 * Person outlines from the tracker (`outline` on a detection, `tracker/src/film_room_tracker/outlines.py`):
 * base64 x, y byte pairs, 0 to 255 across the box, clockwise from the top of the head, the same number of
 * points on every box. Relative to the box, so an outline slides with its box between the tracker's frames,
 * and with a fixed count and start, one frame's outline morphs point by point into the next.
 */
export type Point = [number, number];

const decoded = new Map<string, Point[]>();

/** The outline's points as fractions of its box (0 to 1); empty for text that is not an outline. */
export function decodeOutline(text: string): Point[] {
  const hit = decoded.get(text);
  if (hit) return hit;
  let points: Point[] = [];
  try {
    const raw = atob(text);
    if (raw.length >= 6 && raw.length % 2 === 0) {
      for (let i = 0; i < raw.length; i += 2) points.push([raw.charCodeAt(i) / 255, raw.charCodeAt(i + 1) / 255]);
    }
  } catch {
    points = [];
  }
  // A window holds a few thousand outlines; keep the cache from growing for ever on a long film.
  if (decoded.size > 20000) decoded.clear();
  decoded.set(text, points);
  return points;
}

/**
 * The outline in frame fractions for the box [x, y, w, h]. Between two frames (`to`, `k` from `boxesAt`) the
 * points move part of the way from one frame's shape to the next, so outlines flow instead of jumping.
 */
export function outlineIn(box: Box, outline: string, to?: string, k = 0): Point[] {
  const a = decodeOutline(outline);
  const b = to ? decodeOutline(to) : a;
  const mix = b.length === a.length && k > 0 ? Math.min(k, 1) : 0;
  const [x, y, w, h] = box;
  return a.map(([ax, ay], i) => {
    const [bx, by] = mix ? b[i]! : [ax, ay];
    return [x + (ax + (bx - ax) * mix) * w, y + (ay + (by - ay) * mix) * h];
  });
}

/**
 * A closed, smooth curve through the points (Catmull-Rom as cubic Béziers): each segment's start point and its
 * two control points, ending where the next begins. Shared by the SVG path and the canvas.
 */
export function smoothSegments(points: readonly Point[], tension = 0.5): [Point, Point, Point][] {
  const n = points.length;
  if (n < 3) return [];
  const s = tension / 3;
  return points.map((p1, i) => {
    const p0 = points[(i - 1 + n) % n]!;
    const p2 = points[(i + 1) % n]!;
    const p3 = points[(i + 2) % n]!;
    const c1: Point = [p1[0] + (p2[0] - p0[0]) * s, p1[1] + (p2[1] - p0[1]) * s];
    const c2: Point = [p2[0] - (p3[0] - p1[0]) * s, p2[1] - (p3[1] - p1[1]) * s];
    return [p1, c1, c2];
  });
}

const r5 = (v: number) => Math.round(v * 1e5) / 1e5;

/** An SVG path (in the coordinates of the points) for the smooth closed outline; "" for too few points. */
export function outlinePath(points: readonly Point[]): string {
  const segs = smoothSegments(points);
  if (segs.length === 0) return "";
  const n = points.length;
  const parts = [`M${r5(points[0]![0])} ${r5(points[0]![1])}`];
  segs.forEach(([, c1, c2], i) => {
    const end = points[(i + 1) % n]!;
    parts.push(`C${r5(c1[0])} ${r5(c1[1])} ${r5(c2[0])} ${r5(c2[1])} ${r5(end[0])} ${r5(end[1])}`);
  });
  return `${parts.join("")}Z`;
}

/** Trace the smooth closed outline on a canvas path (the caller strokes or fills it). `map` turns a point into pixels. */
export function traceOutline(
  ctx: Pick<CanvasRenderingContext2D, "moveTo" | "bezierCurveTo" | "closePath">,
  points: readonly Point[],
  map: (p: Point) => Point,
): boolean {
  const segs = smoothSegments(points);
  if (segs.length === 0) return false;
  const n = points.length;
  const [sx, sy] = map(points[0]!);
  ctx.moveTo(sx, sy);
  segs.forEach(([, c1, c2], i) => {
    const [ax, ay] = map(c1);
    const [bx, by] = map(c2);
    const [ex, ey] = map(points[(i + 1) % n]!);
    ctx.bezierCurveTo(ax, ay, bx, by, ex, ey);
  });
  ctx.closePath();
  return true;
}

/**
 * Boxes the tracker filled in across a short gap have no outline of their own: they borrow the nearest outline
 * of the same track in the window (the shape is relative to the box, so it fits the filled-in box).
 */
export function fillOutlines(frames: OverlayFrame[]): OverlayFrame[] {
  const last = new Map<number, { t: number; outline: string }>();
  const next = new Map<number, { t: number; outline: string }>();
  const ahead: (Map<number, { t: number; outline: string }> | null)[] = new Array(frames.length).fill(null);
  for (let i = frames.length - 1; i >= 0; i--) {
    ahead[i] = new Map(next);
    for (const b of frames[i]!.boxes) if (b.outline) next.set(b.trackId, { t: frames[i]!.t, outline: b.outline });
  }
  return frames.map((f, i) => {
    const out = {
      ...f,
      boxes: f.boxes.map((b) => {
        if (b.outline) return b;
        const before = last.get(b.trackId);
        const after = ahead[i]!.get(b.trackId);
        const pick = before && after ? (f.t - before.t <= after.t - f.t ? before : after) : (before ?? after);
        return pick ? { ...b, outline: pick.outline } : b;
      }),
    };
    for (const b of f.boxes) if (b.outline) last.set(b.trackId, { t: f.t, outline: b.outline });
    return out;
  });
}
