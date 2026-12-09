import { describe, expect, it } from "vitest";
import { boxesAt, packOverlayFrames, unpackOverlayFrames } from "./overlay";
import { decodeOutline, fillOutlines, outlineIn, outlinePath, smoothSegments, traceOutline } from "./outline";
import type { OverlayBox, OverlayFrame } from "./types";

/** An outline as the tracker encodes it: byte pairs, 0 to 255 across the box. */
const encode = (points: [number, number][]) => btoa(String.fromCharCode(...points.flat()));
const diamond = encode([
  [128, 0],
  [255, 128],
  [128, 255],
  [0, 128],
]);
const wide = encode([
  [128, 51],
  [255, 128],
  [128, 204],
  [0, 128],
]);

const box = (trackId: number, x: number, extra: Partial<OverlayBox> = {}): OverlayBox => ({
  trackId,
  box: [x, 0.2, 0.1, 0.2],
  interp: false,
  playerId: null,
  suggestion: null,
  team: null,
  opponent: false,
  ...extra,
});

describe("decodeOutline", () => {
  it("reads byte pairs as fractions of the box", () => {
    expect(decodeOutline(diamond)).toEqual([
      [128 / 255, 0],
      [1, 128 / 255],
      [128 / 255, 1],
      [0, 128 / 255],
    ]);
  });

  it("gives nothing for text that is not an outline", () => {
    expect(decodeOutline("%%%")).toEqual([]);
    expect(decodeOutline(btoa("ab"))).toEqual([]);
  });
});

describe("outlineIn", () => {
  it("places the outline on its box", () => {
    const [top, right] = outlineIn([0.5, 0.2, 0.1, 0.2], diamond);
    expect(top![0]).toBeCloseTo(0.55, 2);
    expect(top![1]).toBeCloseTo(0.2, 5);
    expect(right![0]).toBeCloseTo(0.6, 5);
  });

  it("morphs part of the way to the next frame's shape", () => {
    const half = outlineIn([0, 0, 1, 1], diamond, wide, 0.5);
    expect(half[0]![1]).toBeCloseTo(25.5 / 255, 5);
    expect(outlineIn([0, 0, 1, 1], diamond, wide, 0)[0]![1]).toBe(0);
  });
});

describe("smooth outline", () => {
  const square: [number, number][] = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ];

  it("passes through every point with one curve per point", () => {
    const segs = smoothSegments(square);
    expect(segs.map(([p]) => p)).toEqual(square);
    // Rounded corners: the control points leave the corner along the curve, not straight down the edge.
    expect(segs[0]![1][1]).toBeLessThan(0);
    const path = outlinePath(square);
    expect(path.startsWith("M0 0C")).toBe(true);
    expect(path.endsWith("Z")).toBe(true);
    expect(path.match(/C/g)).toHaveLength(4);
  });

  it("draws the same curve on a canvas, in pixels", () => {
    const calls: string[] = [];
    const ctx = {
      moveTo: (x: number, y: number) => calls.push(`M${x},${y}`),
      bezierCurveTo: (...a: number[]) => calls.push(`C${a.slice(4).join(",")}`),
      closePath: () => calls.push("Z"),
    };
    expect(traceOutline(ctx, square, ([x, y]) => [x * 100, y * 50])).toBe(true);
    expect(calls).toEqual(["M0,0", "C100,0", "C100,50", "C0,50", "C0,0", "Z"]);
    expect(traceOutline(ctx, square.slice(0, 2), (p) => p)).toBe(false);
  });
});

describe("outlines on the overlay", () => {
  it("are sent only when asked for, and round-trip", () => {
    const frames: OverlayFrame[] = [{ t: 1, boxes: [box(1, 0.1, { outline: diamond }), box(2, 0.5)] }];
    expect(unpackOverlayFrames(packOverlayFrames(frames))[0]!.boxes[0]!.outline).toBeUndefined();
    const back = unpackOverlayFrames(packOverlayFrames(frames, true))[0]!.boxes;
    expect(back[0]!.outline).toBe(diamond);
    expect(back[1]!.outline).toBeUndefined();
  });

  it("flow from one frame's shape to the next while the video plays", () => {
    const frames: OverlayFrame[] = [
      { t: 0, boxes: [box(1, 0.1, { outline: diamond })] },
      { t: 1, boxes: [box(1, 0.3, { outline: wide })] },
    ];
    const b = boxesAt(frames, 0.25, 1)!.boxes[0]!;
    expect(b.box[0]).toBeCloseTo(0.15, 5);
    expect(b).toMatchObject({ outline: diamond, outlineTo: wide, outlineK: 0.25 });
  });

  it("give a filled-in box the nearest outline of its track", () => {
    const frames: OverlayFrame[] = [
      { t: 0, boxes: [box(1, 0.1, { outline: diamond }), box(2, 0.5)] },
      { t: 1, boxes: [box(1, 0.1, { interp: true }), box(2, 0.5)] },
      { t: 1.5, boxes: [box(1, 0.1, { interp: true })] },
      { t: 2, boxes: [box(1, 0.1, { outline: wide })] },
    ];
    const filled = fillOutlines(frames);
    expect(filled[1]!.boxes[0]!.outline).toBe(diamond);
    expect(filled[2]!.boxes[0]!.outline).toBe(wide);
    expect(filled[1]!.boxes[1]!.outline).toBeUndefined();
  });
});
