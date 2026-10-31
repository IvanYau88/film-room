import type { Box } from "./labels";
import type { OverlayFrame } from "./types";

/**
 * Follow-crop: a smoothed, zoomed window on one labelled player, for playing a clip from the coach's
 * own copy of the original file. Pure, so the camera's behaviour is tested without a video.
 *
 * All positions are normalized video coordinates (0 to 1); the crop keeps the video's aspect ratio.
 */

/** A player's box at YouTube time t, interpolated between frames up to `maxGapSec` apart. */
export function playerBoxAt(frames: OverlayFrame[], playerId: string, t: number, maxGapSec = 0.6): Box | null {
  let before: { t: number; box: Box } | null = null;
  let after: { t: number; box: Box } | null = null;
  for (const f of frames) {
    const b = f.boxes.find((x) => x.playerId === playerId);
    if (!b) continue;
    if (f.t <= t && (!before || f.t > before.t)) before = { t: f.t, box: b.box };
    if (f.t >= t && (!after || f.t < after.t)) after = { t: f.t, box: b.box };
  }
  if (before && after && after.t - before.t <= maxGapSec) {
    if (after.t === before.t) return before.box;
    const k = (t - before.t) / (after.t - before.t);
    return before.box.map((v, i) => v + (after!.box[i]! - v) * k) as Box;
  }
  const near = [before, after].filter((x) => x && Math.abs(x.t - t) <= maxGapSec / 2) as Array<{ t: number; box: Box }>;
  return near.sort((a, b) => Math.abs(a.t - t) - Math.abs(b.t - t))[0]?.box ?? null;
}

/** Players labelled anywhere in these frames, most often seen first. */
export function playersInFrames(frames: OverlayFrame[]): string[] {
  const seen = new Map<string, number>();
  for (const f of frames) for (const b of f.boxes) if (b.playerId) seen.set(b.playerId, (seen.get(b.playerId) ?? 0) + 1);
  return [...seen.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

export interface Crop {
  /** Top-left corner and size of the visible window, as fractions of the video (size is both w and h). */
  x: number;
  y: number;
  size: number;
}

export const FULL_FRAME: Crop = { x: 0, y: 0, size: 1 };

export interface CameraParams {
  /** The crop is this many times the player's box height... */
  boxHeights: number;
  /** ...but never smaller than this share of the frame (too much zoom is just blur). */
  minSize: number;
  /** Seconds for the centre and the zoom to cover about two thirds of the way to a new target. */
  panTauSec: number;
  zoomTauSec: number;
  /** After the player has been missing this long, ease back out to the whole frame. */
  lostSec: number;
}

export const DEFAULT_CAMERA: CameraParams = { boxHeights: 7, minSize: 0.22, panTauSec: 0.35, zoomTauSec: 0.8, lostSec: 1.2 };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The crop that centres a box, clamped to stay inside the frame. */
export function targetCrop(box: Box, p: CameraParams = DEFAULT_CAMERA): Crop {
  const size = clamp(box[3] * p.boxHeights, p.minSize, 1);
  const cx = box[0] + box[2] / 2;
  const cy = box[1] + box[3] / 2;
  return { x: clamp(cx - size / 2, 0, 1 - size), y: clamp(cy - size / 2, 0, 1 - size), size };
}

/** Exponentially smoothed camera: call `update` every animation frame. */
export class FollowCamera {
  private crop: Crop = FULL_FRAME;
  private missing = Infinity;

  constructor(private readonly p: CameraParams = DEFAULT_CAMERA) {}

  /** Jump straight to the player (on seek), or to the whole frame without one. */
  reset(box: Box | null): Crop {
    this.crop = box ? targetCrop(box, this.p) : FULL_FRAME;
    this.missing = box ? 0 : Infinity;
    return this.crop;
  }

  update(box: Box | null, dtSec: number): Crop {
    const dt = clamp(dtSec, 0, 0.5);
    let target: Crop;
    if (box) {
      this.missing = 0;
      target = targetCrop(box, this.p);
    } else {
      this.missing += dt;
      if (this.missing < this.p.lostSec) return this.crop; // hold through a short gap
      target = FULL_FRAME;
    }
    const a = 1 - Math.exp(-dt / this.p.panTauSec);
    const z = 1 - Math.exp(-dt / this.p.zoomTauSec);
    const size = this.crop.size + (target.size - this.crop.size) * z;
    // Smooth the centre, then clamp the window to the frame at its new size.
    const cx = this.crop.x + this.crop.size / 2 + (target.x + target.size / 2 - (this.crop.x + this.crop.size / 2)) * a;
    const cy = this.crop.y + this.crop.size / 2 + (target.y + target.size / 2 - (this.crop.y + this.crop.size / 2)) * a;
    this.crop = { x: clamp(cx - size / 2, 0, 1 - size), y: clamp(cy - size / 2, 0, 1 - size), size };
    return this.crop;
  }
}

/** CSS transform (with transform-origin 0 0) that shows `crop` of an element filling its container. */
export function cropTransform(crop: Crop): string {
  const s = 1 / crop.size;
  return `scale(${s}) translate(${-crop.x * 100}%, ${-crop.y * 100}%)`;
}
