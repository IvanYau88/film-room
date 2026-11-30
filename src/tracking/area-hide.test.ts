import { describe, expect, it } from "vitest";
import { tracksInArea } from "./area-hide";
import type { TrackingFrame } from "./schema";

type Det = TrackingFrame["dets"][number];
const det = (track_id: number, footX: number, footY: number): Det => ({
  track_id,
  box: [footX - 0.01, footY - 0.05, 0.02, 0.05],
  conf: 0.9,
});
/** The camera pans right by `dx` (normalized) each frame: a still point moves left by dx in the picture. */
const pan = (dx: number): [number, number, number, number, number, number, number, number] => [1, 0, -dx, 0, 1, 0, 0, 0];

describe("tracksInArea", () => {
  // Ten frames; the drone pans right 0.05 a frame. Spectator 1 stands at ground x 0.9 (in frame 0's picture)
  // and drifts left in the picture; spectator 2 is off screen at first and walks into view at ground x 1.1;
  // player 3 runs across the field; player 4 is named and stands in the area.
  const frames: TrackingFrame[] = Array.from({ length: 10 }, (_, k) => {
    const shift = 0.05 * k;
    const dets: Det[] = [det(1, 0.9 - shift, 0.5), det(3, 0.2 + 0.08 * k - shift, 0.5), det(4, 0.85 - shift, 0.6)];
    if (k >= 4) dets.push(det(2, 1.1 - shift, 0.45));
    return { i: k, t: k * 0.5, dets, cam: k === 0 ? null : pan(0.05) };
  });

  it("follows the patch of ground through the pan and catches people who come into view", () => {
    const area = { x1: 0.8, y1: 0.3, x2: 1, y2: 0.7 };
    expect(tracksInArea(frames, area, 0, [], new Set([4]))).toEqual([1]);
    // Dragged later, when the sideline has moved left: the same ground, now catching spectator 2 too.
    const later = { x1: 0.65, y1: 0.3, x2: 1, y2: 0.7 };
    expect(tracksInArea(frames, later, 1.5, [], new Set([4]))).toEqual([1, 2]);
  });

  it("stays on the screen without camera motion", () => {
    const still = frames.map((f) => ({ ...f, cam: undefined }));
    expect(tracksInArea(still, { x1: 0.55, y1: 0.3, x2: 1, y2: 0.7 }, 0, [])).toEqual([1, 2, 4]);
  });
});
