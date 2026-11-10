import { describe, expect, it } from "vitest";
import { drawScene, lineWidths, type PenContext } from "./render";
import type { Stroke } from "./strokes";

/** Records the drawing calls that matter: each stroke() or fill() with the style it used. */
function recorder() {
  const marks: Array<{ op: "stroke" | "fill"; color: string; alpha: number; width: number; points: number }> = [];
  let points = 0;
  const ctx = {
    globalAlpha: 1,
    strokeStyle: "",
    fillStyle: "",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    beginPath: () => void (points = 0),
    moveTo: () => void points++,
    lineTo: () => void points++,
    quadraticCurveTo: () => void points++,
    arc: () => void points++,
    stroke: () => void marks.push({ op: "stroke", color: String(ctx.strokeStyle), alpha: ctx.globalAlpha, width: ctx.lineWidth, points }),
    fill: () => void marks.push({ op: "fill", color: String(ctx.fillStyle), alpha: ctx.globalAlpha, width: ctx.lineWidth, points }),
    clearRect: () => void marks.splice(0),
    save: () => {},
    restore: () => {},
  };
  return { ctx: ctx as unknown as PenContext, marks };
}

const pen: Stroke = {
  id: "a",
  tool: "pen",
  color: "red",
  atSec: 10,
  frozen: false,
  points: [
    [0.1, 0.1, 0],
    [0.2, 0.2, 0.2],
    [0.3, 0.3, 0.4],
    [0.4, 0.4, 0.6],
  ],
};
const highlight: Stroke = { ...pen, id: "b", tool: "highlighter", color: "yellow", frozen: true, points: [[0.5, 0.5, 0], [0.6, 0.5, 0]] };

describe("drawScene", () => {
  it("draws a pen line with a dark edge under it, as far as replay has reached", () => {
    const { ctx, marks } = recorder();
    drawScene(ctx, [pen], 10.3, null, 640, 360);
    expect(marks.map((m) => [m.color, m.points])).toEqual([
      ["rgb(0 0 0)", 2],
      ["#ff3b30", 2],
    ]);
    drawScene(ctx, [pen], 10.6, null, 640, 360);
    expect(marks.map((m) => m.points)).toEqual([4, 4]);
    expect(marks[1]!.width).toBe(lineWidths(360).pen);
  });

  it("draws a highlighter as one see-through band", () => {
    const { ctx, marks } = recorder();
    drawScene(ctx, [highlight], 10, null, 640, 360);
    expect(marks).toEqual([{ op: "stroke", color: "#ffd60a", alpha: 0.4, width: lineWidths(360).highlighter, points: 2 }]);
  });

  it("draws a single tap as a dot, and the stroke being drawn in full", () => {
    const { ctx, marks } = recorder();
    const tap: Stroke = { ...highlight, points: [[0.5, 0.5, 0]] };
    drawScene(ctx, [], 0, tap, 640, 360);
    expect(marks).toMatchObject([{ op: "fill", points: 1 }]);
    drawScene(ctx, [], 0, pen, 640, 360);
    expect(marks.map((m) => m.points)).toEqual([4, 4]);
  });

  it("draws nothing before a stroke or long after it", () => {
    const { ctx, marks } = recorder();
    drawScene(ctx, [pen, highlight], 5, null, 640, 360);
    expect(marks).toEqual([]);
    drawScene(ctx, [pen, highlight], 30, null, 640, 360);
    expect(marks).toEqual([]);
  });

  it("draws through a zoomed view at the same line width on screen", () => {
    const moves: Array<[number, number]> = [];
    const { ctx, marks } = recorder();
    (ctx as unknown as { moveTo: (x: number, y: number) => void }).moveTo = (x, y) => void moves.push([x, y]);
    drawScene(ctx, [pen], 10.6, null, 640, 360, { x: 0.05, y: 0.05, size: 0.5 });
    // (0.1 - 0.05) / 0.5 of the width and height.
    expect(moves[0]![0]).toBeCloseTo(64);
    expect(moves[0]![1]).toBeCloseTo(36);
    expect(marks[1]!.width).toBe(lineWidths(360).pen);
  });
});
