import { PEN_COLORS, strokeAt, type Stroke, type StrokePoint } from "./strokes";

/** The 2D context calls the pen layer uses (a subset, so tests can record them). */
export type PenContext = Pick<
  CanvasRenderingContext2D,
  | "beginPath"
  | "moveTo"
  | "lineTo"
  | "quadraticCurveTo"
  | "arc"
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

/** A smooth path through the first `count` points: quadratic curves through the midpoints. */
function trace(ctx: PenContext, points: StrokePoint[], count: number, w: number, h: number) {
  const at = (i: number) => [points[i]![0] * w, points[i]![1] * h] as const;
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

function dot(ctx: PenContext, point: StrokePoint, radius: number, w: number, h: number) {
  ctx.beginPath();
  ctx.arc(point[0] * w, point[1] * h, radius, 0, Math.PI * 2);
  ctx.fill();
}

/**
 * Draw one stroke on a context whose units are CSS pixels of a `w` x `h` picture. A highlighter is a
 * wide see-through band, stroked as one path so it does not darken where it crosses itself; a pen line
 * gets a thin dark edge so it reads over white jerseys and bright sky.
 */
export function drawStroke(ctx: PenContext, stroke: Stroke, count: number, alpha: number, w: number, h: number): void {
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
  for (const layer of layers) {
    ctx.globalAlpha = alpha * layer.alpha;
    ctx.strokeStyle = layer.color;
    ctx.fillStyle = layer.color;
    if (count === 1) dot(ctx, stroke.points[0]!, layer.width / 2, w, h);
    else {
      ctx.lineWidth = layer.width;
      trace(ctx, stroke.points, count, w, h);
      ctx.stroke();
    }
  }
  ctx.restore();
}

/**
 * Draw what is on screen at video time `nowSec`: each saved stroke as far as replay has reached, and the
 * stroke being drawn (if any) in full.
 */
export function drawScene(ctx: PenContext, strokes: Stroke[], nowSec: number, live: Stroke | null, w: number, h: number): void {
  ctx.clearRect(0, 0, w, h);
  for (const stroke of strokes) {
    const view = strokeAt(stroke, nowSec);
    if (view) drawStroke(ctx, stroke, view.count, view.alpha, w, h);
  }
  if (live) drawStroke(ctx, live, live.points.length, 1, w, h);
}
