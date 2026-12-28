import { PEN_COLORS, strokeAt, type Stroke, type StrokePoint } from "./strokes";

/** The 2D context calls the pen layer uses (a subset, so tests can record them). */
export type PenContext = Pick<
  CanvasRenderingContext2D,
  | "beginPath"
  | "moveTo"
  | "lineTo"
  | "quadraticCurveTo"
  | "arc"
  | "ellipse"
  | "closePath"
  | "stroke"
  | "fill"
  | "clearRect"
  | "save"
  | "restore"
  | "globalAlpha"
  | "strokeStyle"
  | "fillStyle"
  | "lineWidth"
  | "lineCap"
  | "lineJoin"
>;

/** Line widths in CSS pixels for a picture `height` px tall, so a drawing keeps its look at any size. */
export function lineWidths(height: number): { pen: number; highlighter: number; outline: number } {
  const pen = Math.max(2.5, height * 0.009);
  return { pen, highlighter: Math.max(10, height * 0.04), outline: pen + Math.max(1.5, height * 0.004) };
}

/**
 * The part of the picture on screen (a follow view zooms in): top-left corner and size, as fractions of
 * the picture. Lines keep their width on screen whatever the zoom.
 */
export interface PenView {
  x: number;
  y: number;
  size: number;
}

export const WHOLE_PICTURE: PenView = { x: 0, y: 0, size: 1 };

const project = (p: StrokePoint, v: PenView, w: number, h: number) =>
  [((p[0] - v.x) / v.size) * w, ((p[1] - v.y) / v.size) * h] as const;

/** A smooth path through the first `count` points: quadratic curves through the midpoints. */
function trace(ctx: PenContext, points: StrokePoint[], count: number, w: number, h: number, v: PenView) {
  const at = (i: number) => project(points[i]!, v, w, h);
  ctx.beginPath();
  const [x0, y0] = at(0);
  ctx.moveTo(x0, y0);
  for (let i = 1; i < count - 1; i++) {
    const [x, y] = at(i);
    const [nx, ny] = at(i + 1);
    ctx.quadraticCurveTo(x, y, (x + nx) / 2, (y + ny) / 2);
  }
  if (count > 1) ctx.lineTo(...at(count - 1));
}

function dot(ctx: PenContext, point: StrokePoint, radius: number, w: number, h: number, v: PenView) {
  const [x, y] = project(point, v, w, h);
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
}

/** A ring lies on the grass, so the drone sees it flattened. */
const RING_FLATTEN = 0.4;
/** A tap's ring, as a fraction of the picture width: about the feet of a player near the drone. */
const TAP_RING = 0.022;

/** A ring from its centre through the point it was dragged to, or of the usual size for a tap. */
function traceRing(ctx: PenContext, points: StrokePoint[], w: number, h: number, v: PenView) {
  const [x, y] = project(points[0]!, v, w, h);
  const edge = points[1] && project(points[1], v, w, h);
  const dragged = edge ? Math.hypot(edge[0] - x, (edge[1] - y) / RING_FLATTEN) : 0;
  const rx = Math.max(dragged, (TAP_RING * w) / v.size);
  ctx.beginPath();
  ctx.ellipse(x, y, rx, rx * RING_FLATTEN, 0, 0, Math.PI * 2);
}

/** The two sides of an arrow's head, added to the path of its line. It points the way the line's last stretch goes. */
function traceArrowHead(ctx: PenContext, points: StrokePoint[], count: number, w: number, h: number, v: PenView) {
  const size = lineWidths(h).pen * 5;
  const [x, y] = project(points[count - 1]!, v, w, h);
  let from = project(points[0]!, v, w, h);
  for (let i = count - 2; i > 0; i--) {
    const p = project(points[i]!, v, w, h);
    if (Math.hypot(x - p[0], y - p[1]) >= size) {
      from = p;
      break;
    }
  }
  const angle = Math.atan2(y - from[1], x - from[0]);
  const side = (turn: number) => [x - size * Math.cos(angle + turn), y - size * Math.sin(angle + turn)] as const;
  ctx.moveTo(...side(0.5));
  ctx.lineTo(x, y);
  ctx.lineTo(...side(-0.5));
}

/**
 * Draw one stroke on a context whose units are CSS pixels of a `w` x `h` picture. A highlighter is a
 * wide see-through band, stroked as one path so it does not darken where it crosses itself; a pen line
 * gets a thin dark edge so it reads over white jerseys and bright sky, and so do a ring, an arrow and the
 * edge of an area, which is filled see-through.
 */
export function drawStroke(
  ctx: PenContext,
  stroke: Stroke,
  count: number,
  alpha: number,
  w: number,
  h: number,
  view: PenView = WHOLE_PICTURE,
): void {
  if (count < 1) return;
  const widths = lineWidths(h);
  const color = PEN_COLORS[stroke.color];
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const layers: Array<{ color: string; width: number; alpha: number }> =
    stroke.tool === "highlighter"
      ? [{ color, width: widths.highlighter, alpha: 0.4 }]
      : [
          { color: "rgb(0 0 0)", width: widths.outline, alpha: 0.45 },
          { color, width: widths.pen, alpha: 1 },
        ];
  if (stroke.tool === "area" && count > 2) {
    ctx.globalAlpha = alpha * 0.3;
    ctx.fillStyle = color;
    trace(ctx, stroke.points, count, w, h, view);
    ctx.closePath();
    ctx.fill();
  }
  for (const layer of layers) {
    ctx.globalAlpha = alpha * layer.alpha;
    ctx.strokeStyle = layer.color;
    ctx.fillStyle = layer.color;
    if (stroke.tool === "ring") {
      ctx.lineWidth = layer.width;
      traceRing(ctx, stroke.points, w, h, view);
      ctx.stroke();
    } else if (count === 1) dot(ctx, stroke.points[0]!, layer.width / 2, w, h, view);
    else {
      ctx.lineWidth = layer.width;
      trace(ctx, stroke.points, count, w, h, view);
      if (stroke.tool === "arrow") traceArrowHead(ctx, stroke.points, count, w, h, view);
      if (stroke.tool === "area" && count > 2) ctx.closePath();
      ctx.stroke();
    }
  }
  ctx.restore();
}

/**
 * Draw what is on screen at video time `nowSec`: each saved stroke as far as replay has reached, and the
 * stroke being drawn (if any) in full, seen through `view`.
 */
export function drawScene(
  ctx: PenContext,
  strokes: Stroke[],
  nowSec: number,
  live: Stroke | null,
  w: number,
  h: number,
  view: PenView = WHOLE_PICTURE,
): void {
  ctx.clearRect(0, 0, w, h);
  for (const stroke of strokes) {
    const shown = strokeAt(stroke, nowSec);
    if (shown) drawStroke(ctx, stroke, shown.count, shown.alpha, w, h, view);
  }
  if (live) drawStroke(ctx, live, live.points.length, 1, w, h, view);
}
