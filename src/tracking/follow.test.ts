import { describe, expect, it } from "vitest";
import { cropTransform, DEFAULT_CAMERA, FollowCamera, FULL_FRAME, playerBoxAt, playersInFrames, targetCrop } from "./follow";
import type { Box } from "./labels";
import type { OverlayFrame } from "./types";

const frame = (t: number, boxes: Array<[string | null, Box]>): OverlayFrame => ({
  t,
  boxes: boxes.map(([playerId, box], i) => ({ trackId: i + 1, box, interp: false, playerId, suggestion: null, team: null })),
});

describe("playerBoxAt", () => {
  const frames = [
    frame(10, [["josh", [0.1, 0.5, 0.01, 0.04]], ["ryan", [0.8, 0.2, 0.01, 0.04]]]),
    frame(10.2, [["josh", [0.2, 0.5, 0.01, 0.04]]]),
    frame(12, [["josh", [0.6, 0.5, 0.01, 0.04]]]),
  ];

  it("interpolates between nearby frames", () => {
    const b = playerBoxAt(frames, "josh", 10.1)!;
    expect(b[0]).toBeCloseTo(0.15);
  });

  it("holds the nearest box briefly but not across a long gap", () => {
    expect(playerBoxAt(frames, "josh", 10.4)![0]).toBeCloseTo(0.2);
    expect(playerBoxAt(frames, "josh", 11)).toBeNull();
    expect(playerBoxAt(frames, "ryan", 10.2)).toEqual([0.8, 0.2, 0.01, 0.04]);
    expect(playerBoxAt(frames, "noah", 10)).toBeNull();
  });

  it("lists labelled players, most seen first", () => {
    expect(playersInFrames(frames)).toEqual(["josh", "ryan"]);
  });
});

describe("targetCrop", () => {
  it("frames the player at several box heights, inside the frame", () => {
    const c = targetCrop([0.5, 0.5, 0.01, 0.05]);
    expect(c.size).toBeCloseTo(0.35);
    expect(c.x + c.size / 2).toBeCloseTo(0.505);
    const corner = targetCrop([0.99, 0.0, 0.01, 0.02]);
    expect(corner.size).toBe(DEFAULT_CAMERA.minSize);
    expect(corner.x + corner.size).toBeCloseTo(1);
    expect(corner.y).toBe(0);
    expect(targetCrop([0, 0, 0.2, 0.5]).size).toBe(1);
  });
});

describe("FollowCamera", () => {
  it("moves smoothly toward the player instead of jumping", () => {
    const cam = new FollowCamera();
    cam.reset([0.2, 0.5, 0.01, 0.05]);
    const before = cam.update([0.2, 0.5, 0.01, 0.05], 1 / 60);
    const step = cam.update([0.7, 0.5, 0.01, 0.05], 1 / 60);
    const target = targetCrop([0.7, 0.5, 0.01, 0.05]);
    expect(step.x).toBeGreaterThan(before.x);
    expect(step.x).toBeLessThan(target.x / 2);
    let c = step;
    for (let i = 0; i < 180; i++) c = cam.update([0.7, 0.5, 0.01, 0.05], 1 / 60);
    expect(c.x).toBeCloseTo(target.x, 2);
  });

  it("holds through a short gap, then eases back to the whole frame", () => {
    const cam = new FollowCamera();
    const start = cam.reset([0.5, 0.5, 0.01, 0.05]);
    expect(cam.update(null, 0.5)).toEqual(start);
    let c = start;
    for (let i = 0; i < 300; i++) c = cam.update(null, 1 / 60);
    expect(c.size).toBeCloseTo(1, 2);
    expect(cam.reset(null)).toEqual(FULL_FRAME);
  });

  it("turns a crop into a CSS transform", () => {
    expect(cropTransform({ x: 0.25, y: 0.5, size: 0.5 })).toBe("scale(2) translate(-25%, -50%)");
  });
});
