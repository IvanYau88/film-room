import { describe, expect, it } from "vitest";
import {
  addPoint,
  dueFreeze,
  FADE_SEC,
  farEnough,
  FROZEN_HOLD_SEC,
  freezeSeconds,
  freezesOf,
  isDrawing,
  LIVE_HOLD_SEC,
  makePoint,
  MAX_STROKE_POINTS,
  mustSplit,
  newStrokeId,
  rearm,
  strokeAt,
  type Stroke,
} from "./strokes";

const stroke = (over: Partial<Stroke>): Stroke => ({
  id: "s",
  tool: "pen",
  color: "yellow",
  atSec: 10,
  frozen: false,
  points: [
    [0.1, 0.1, 0],
    [0.2, 0.2, 0.5],
    [0.3, 0.3, 1],
  ],
  ...over,
});

describe("isDrawing", () => {
  it("drops a stray tap with the arrow or the area, and keeps one with the ring or the pen", () => {
    const tap = [[0.5, 0.5, 0]] as Stroke["points"];
    const shake = [...tap, [0.503, 0.5, 0], [0.503, 0.503, 0]] as Stroke["points"];
    for (const tool of ["arrow", "area"] as const) {
      expect(isDrawing(stroke({ tool, points: tap }))).toBe(false);
      expect(isDrawing(stroke({ tool, points: shake }))).toBe(false);
      expect(isDrawing(stroke({ tool }))).toBe(true);
    }
    expect(isDrawing(stroke({ tool: "area", points: [[0.1, 0.1, 0], [0.5, 0.5, 0]] }))).toBe(false);
    for (const tool of ["pen", "highlighter", "ring"] as const) expect(isDrawing(stroke({ tool, points: tap }))).toBe(true);
  });
});

describe("addPoint", () => {
  const full = () => Array.from({ length: MAX_STROKE_POINTS }, (): [number, number, number] => [0.1, 0.1, 0]);

  it("ends an arrow or area where the pen is, even when it has no room left", () => {
    for (const tool of ["arrow", "area"] as const) {
      const s = stroke({ tool, points: full() });
      addPoint(s, [0.9, 0.8, 0]);
      expect(s.points).toHaveLength(MAX_STROKE_POINTS);
      expect(s.points.at(-1)).toEqual([0.9, 0.8, 0]);
      expect(mustSplit(s)).toBe(false);
    }
  });

  it("carries a full pen line on as a new stroke", () => {
    const s = stroke({ points: full().slice(1) });
    expect(mustSplit(s)).toBe(false);
    addPoint(s, [0.9, 0.8, 0]);
    expect(mustSplit(s)).toBe(true);
  });

  it("keeps a ring's centre and its latest edge", () => {
    const s = stroke({ tool: "ring", points: [[0.5, 0.5, 0]] });
    addPoint(s, [0.6, 0.5, 0]);
    addPoint(s, [0.7, 0.5, 0]);
    expect(s.points).toEqual([[0.5, 0.5, 0], [0.7, 0.5, 0]]);
  });
});

describe("strokeAt", () => {
  it("draws a live stroke point by point as the video reaches each one", () => {
    const s = stroke({});
    expect(strokeAt(s, 9)).toBeNull();
    expect(strokeAt(s, 10)).toEqual({ count: 1, alpha: 1 });
    expect(strokeAt(s, 10.6)).toEqual({ count: 2, alpha: 1 });
    expect(strokeAt(s, 11)).toEqual({ count: 3, alpha: 1 });
  });

  it("keeps a live stroke a moment after its last point, then fades it out", () => {
    const s = stroke({});
    expect(strokeAt(s, 11 + LIVE_HOLD_SEC)?.alpha).toBe(1);
    expect(strokeAt(s, 11 + LIVE_HOLD_SEC + FADE_SEC / 2)?.alpha).toBeCloseTo(0.5);
    expect(strokeAt(s, 11 + LIVE_HOLD_SEC + FADE_SEC)).toBeNull();
  });

  it("shows a freeze-frame stroke whole on its frame, even landing a hair early", () => {
    const s = stroke({ frozen: true, points: [[0.1, 0.1, 0], [0.5, 0.5, 0]] });
    expect(strokeAt(s, 9.97)).toEqual({ count: 2, alpha: 1 });
    expect(strokeAt(s, 10 + FROZEN_HOLD_SEC)?.alpha).toBe(1);
    expect(strokeAt(s, 10 + FROZEN_HOLD_SEC + FADE_SEC)).toBeNull();
    expect(strokeAt(s, 9.9)).toBeNull();
  });
});

describe("freezes", () => {
  const frozen = (atSec: number): Stroke => stroke({ atSec, frozen: true, points: [[0.5, 0.5, 0]] });

  it("groups freeze-frame strokes on one frame into one pause, longer for more strokes", () => {
    const freezes = freezesOf([frozen(12), stroke({ atSec: 11 }), frozen(5), frozen(12.02), frozen(12)]);
    expect(freezes).toEqual([
      { atSec: 5, seconds: freezeSeconds(1) },
      { atSec: 12, seconds: freezeSeconds(3) },
    ]);
    expect(freezeSeconds(1)).toBeLessThan(freezeSeconds(3));
    expect(freezeSeconds(40)).toBe(6);
  });

  it("pauses once per pass as playback reaches a frame", () => {
    const freezes = freezesOf([frozen(12)]);
    const shown = new Set<number>();
    expect(dueFreeze(freezes, 11.9, shown)).toBeNull();
    const due = dueFreeze(freezes, 12.02, shown);
    expect(due?.atSec).toBe(12);
    shown.add(12);
    expect(dueFreeze(freezes, 12.05, shown)).toBeNull();
    // A stroke the coach just drew on a nearby time of the same frame counts as shown.
    expect(dueFreeze(freezes, 12.05, new Set([12.03]))).toBeNull();
    // Playback that jumped well past the frame does not stop for it.
    expect(dueFreeze(freezes, 14, new Set())).toBeNull();
  });

  it("pauses again after playback goes back before the frame", () => {
    const freezes = freezesOf([frozen(12)]);
    const shown = new Set([12]);
    rearm(shown, 12.5);
    expect(shown.has(12)).toBe(true);
    rearm(shown, 8);
    expect(dueFreeze(freezes, 12, shown)?.atSec).toBe(12);
  });
});

describe("newStrokeId", () => {
  it("makes a v4 uuid, also without crypto.randomUUID", () => {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    expect(newStrokeId()).toMatch(uuid);
    const original = crypto.randomUUID;
    Object.defineProperty(crypto, "randomUUID", { value: undefined, configurable: true });
    try {
      expect(newStrokeId()).toMatch(uuid);
    } finally {
      Object.defineProperty(crypto, "randomUUID", { value: original, configurable: true });
    }
  });
});

describe("points", () => {
  it("keeps points inside the picture, rounded", () => {
    expect(makePoint(-0.2, 0.123456, -1)).toEqual([0, 0.1235, 0]);
    expect(makePoint(1.4, 0.5, 1.23456)).toEqual([1, 0.5, 1.235]);
  });

  it("drops points that barely moved", () => {
    expect(farEnough(undefined, 0, 0)).toBe(true);
    expect(farEnough([0.5, 0.5, 0], 0.5005, 0.5)).toBe(false);
    expect(farEnough([0.5, 0.5, 0], 0.51, 0.5)).toBe(true);
  });
});
