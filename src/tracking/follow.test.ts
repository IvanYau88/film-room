import { describe, expect, it } from "vitest";
import {
  boxOnPath,
  cropTransform,
  DEFAULT_CAMERA,
  FollowCamera,
  followPath,
  followStatus,
  FULL_FRAME,
  labelledIn,
  pathOf,
  playerPath,
  playersInFrames,
  targetCrop,
  zoomCropAt,
} from "./follow";
import type { Box, TrackLabel } from "./labels";
import type { TrackingFrame } from "./schema";
import type { OverlayFrame } from "./types";

const frame = (t: number, boxes: Array<[string | null, Box]>): OverlayFrame => ({
  t,
  boxes: boxes.map(([playerId, box], i) => ({ trackId: i + 1, box, interp: false, playerId, suggestion: null, team: null, opponent: false })),
});

describe("boxOnPath over pathOf", () => {
  const frames = [
    frame(10, [["joel", [0.1, 0.5, 0.01, 0.04]], ["rory", [0.8, 0.2, 0.01, 0.04]]]),
    frame(10.2, [["joel", [0.2, 0.5, 0.01, 0.04]]]),
    frame(12, [["joel", [0.6, 0.5, 0.01, 0.04]]]),
  ];

  it("interpolates between nearby frames", () => {
    const b = boxOnPath(pathOf(frames, "joel"), 10.1)!;
    expect(b[0]).toBeCloseTo(0.15);
  });

  it("holds the nearest box briefly but not across a long gap", () => {
    expect(boxOnPath(pathOf(frames, "joel"), 10.4)![0]).toBeCloseTo(0.2);
    expect(boxOnPath(pathOf(frames, "joel"), 11)).toBeNull();
    expect(boxOnPath(pathOf(frames, "rory"), 10.2)).toEqual([0.8, 0.2, 0.01, 0.04]);
    expect(boxOnPath(pathOf(frames, "nolan"), 10)).toBeNull();
  });

  it("lists labelled players, most seen first", () => {
    expect(playersInFrames(frames)).toEqual(["joel", "rory"]);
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

describe("boxOnPath", () => {
  const path = [
    { t: 1, box: [0.1, 0.1, 0.1, 0.1] as Box },
    { t: 1.5, box: [0.3, 0.1, 0.1, 0.1] as Box },
    { t: 4, box: [0.9, 0.1, 0.1, 0.1] as Box },
  ];

  it("interpolates, holds briefly at the ends and gives up in a long gap", () => {
    expect(boxOnPath(path, 1.25)![0]).toBeCloseTo(0.2);
    expect(boxOnPath(path, 1)).toEqual(path[0]!.box);
    expect(boxOnPath(path, 4)).toEqual(path[2]!.box);
    expect(boxOnPath(path, 1.7)![0]).toBeCloseTo(0.3);
    expect(boxOnPath(path, 2.5)).toBeNull();
    expect(boxOnPath(path, 0.5)).toBeNull();
    expect(boxOnPath([], 1)).toBeNull();
  });

  it("keeps only the player's own boxes from the frames, in time order", () => {
    const frames = [frame(1.4, [["rory", [0.5, 0.5, 0.01, 0.04]], ["joel", [0.3, 0.5, 0.01, 0.04]]]), frame(1, [["joel", [0.1, 0.5, 0.01, 0.04]]])];
    expect(pathOf(frames, "joel")).toEqual([
      { t: 1, box: [0.1, 0.5, 0.01, 0.04] },
      { t: 1.4, box: [0.3, 0.5, 0.01, 0.04] },
    ]);
    expect(boxOnPath(pathOf(frames, "joel"), 1.2)![0]).toBeCloseTo(0.2);
  });
});

describe("playerPath", () => {
  const det = (track_id: number, box: Box) => ({ track_id, box, conf: 0.9 });
  const frames = [
    { t: 9, dets: [det(1, [0.1, 0.2, 0.02, 0.04]), det(2, [0.5, 0.5, 0.02, 0.04])] },
    { t: 10, dets: [det(1, [0.12, 0.2, 0.02, 0.04]), det(2, [0.5, 0.5, 0.02, 0.04])] },
    { t: 11, dets: [det(3, [0.2, 0.25, 0.02, 0.04]), det(2, [0.6, 0.5, 0.02, 0.04])] },
    { t: 30, dets: [det(3, [0.3, 0.3, 0.02, 0.04])] },
  ] as unknown as TrackingFrame[];
  const labels: TrackLabel[] = [
    { id: "a", trackId: 1, playerId: "joel", startT: 0, endT: 10.5 },
    { id: "b", trackId: 2, playerId: "rory", startT: 0, endT: 60 },
    // Joel's track broke and the coach named the new one.
    { id: "c", trackId: 3, playerId: "joel", startT: 11, endT: 60 },
  ];
  const run = { youtubeOffsetSec: 100, width: 1920, height: 1080 };

  it("sends only the player's own boxes, on the YouTube clock and inside the clip", () => {
    const path = playerPath(frames, labels, "joel", run, { fromSec: 109.5, toSec: 112 });
    expect(path).toEqual([
      { t: 110, box: [0.12, 0.2, 0.02, 0.04] },
      { t: 111, box: [0.2, 0.25, 0.02, 0.04] },
    ]);
    expect(Object.keys(path[0]!)).toEqual(["t", "box"]);
  });

  it("moves boxes into the 16:9 player box YouTube letterboxes the video in", () => {
    // A 4:3 video fills the middle three quarters of the player's width.
    const [p] = playerPath(frames, labels, "joel", { ...run, width: 1440 }, { fromSec: 109, toSec: 109 });
    expect(p!.box[0]).toBeCloseTo(0.125 + 0.1 * 0.75);
    expect(p!.box[2]).toBeCloseTo(0.02 * 0.75);
    expect(p!.box[1]).toBeCloseTo(0.2);
  });

  it("knows from the labels alone whether a player is named in a range", () => {
    expect(labelledIn(labels, "joel", 10.6, 10.9)).toBe(false);
    expect(labelledIn(labels, "joel", 10.4, 10.9)).toBe(true);
    expect(labelledIn(labels, "nolan", 0, 60)).toBe(false);
  });
});

describe("cropTransform", () => {
  it("fits an element laid out at another size before zooming", () => {
    expect(cropTransform({ x: 0.25, y: 0.5, size: 0.5 }, 0.25)).toBe("scale(0.5) translate(-25%, -50%)");
  });
});

describe("following on the whole film", () => {
  const box: Box = [0.4, 0.4, 0.05, 0.1];
  const off = (f: OverlayFrame): OverlayFrame => ({ ...f, boxes: f.boxes.map((b) => ({ ...b, offField: true })) });
  const frames = [frame(1, [["p1", box]]), off(frame(2, [["p1", box]])), frame(3, [["p2", box]])];
  const whole = { x: 0, y: 0, w: 1, h: 1 };

  it("follows the player only while they are on the field", () => {
    expect(followPath(frames, "p1", whole).map((p) => p.t)).toEqual([1]);
  });

  it("puts the boxes in the 16:9 player box YouTube letterboxes the video in", () => {
    // A 4:3 video sits in the middle three quarters of the player box.
    const [p] = followPath(frames, "p1", { x: 0.125, y: 0, w: 0.75, h: 1 });
    expect(p!.box[0]).toBeCloseTo(0.125 + 0.4 * 0.75);
  });

  it("says whether the player is followed, on the sideline, or not tracked at that moment", () => {
    expect(followStatus(frames, "p1", 1)).toBe("following");
    expect(followStatus(frames, "p1", 2)).toBe("off-field");
    expect(followStatus(frames, "p1", 3)).toBe("not-in-shot");
    expect(followStatus(frames, "p1", 9)).toBe("not-in-shot");
  });
});

describe("zoomCropAt", () => {
  it("zooms in around the pointer, keeping that spot under it", () => {
    const c = zoomCropAt(FULL_FRAME, [0.25, 0.5], 0.5);
    expect(c.size).toBe(0.5);
    // The spot at a quarter across stays a quarter across the zoomed view.
    expect(c.x + 0.25 * c.size).toBeCloseTo(0.25);
    expect(c.y + 0.5 * c.size).toBeCloseTo(0.5);
  });

  it("stays inside the picture and between the closest zoom and the whole picture", () => {
    expect(zoomCropAt(FULL_FRAME, [0, 0], 0.01).size).toBeCloseTo(1 / 8);
    expect(zoomCropAt({ x: 0.5, y: 0.5, size: 0.5 }, [1, 1], 4)).toEqual(FULL_FRAME);
    const edge = zoomCropAt({ x: 0.7, y: 0.7, size: 0.3 }, [1, 1], 1.2);
    expect(edge.x + edge.size).toBeLessThanOrEqual(1);
  });
});
