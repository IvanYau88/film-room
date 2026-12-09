import { labelAt, type Box, type TrackLabel } from "./labels";
import { contentRect } from "./overlay";
import type { TrackingFrame } from "./schema";
import type { OverlayFrame } from "./types";

/**
 * Follow-crop: a smoothed, zoomed window on one labelled player. It drives both the coach's own copy of
 * the original file and the YouTube embed (scaled and moved inside a clipped frame). Pure, so the
 * camera's behaviour is tested without a video.
 *
 * All positions are normalized coordinates (0 to 1) of whatever is being zoomed: the video for a local
 * file, the 16:9 player box for YouTube. The crop keeps that picture's aspect ratio.
 */

/**
 * How many times larger than its frame the YouTube embed is laid out in a follow view. YouTube picks the
 * stream from the element's size, so a small frame would get a small picture to zoom into.
 */
export const EMBED_SCALE = 3;

/** Where one player is at one moment (YouTube time). */
export interface PathPoint {
  t: number;
  box: Box;
}

/** One player's boxes through these frames, in time order. */
export function pathOf(frames: OverlayFrame[], playerId: string): PathPoint[] {
  const out: PathPoint[] = [];
  for (const f of frames) {
    const b = f.boxes.find((x) => x.playerId === playerId);
    if (b) out.push({ t: f.t, box: b.box });
  }
  return out.sort((a, b) => a.t - b.t);
}

const round4 = (v: number) => Math.round(v * 10000) / 10000;

/**
 * The path a player may be sent for their own clip: only the boxes of tracks labelled as them, between
 * `fromSec` and `toSec` (YouTube time), moved into the 16:9 player box YouTube letterboxes the video in.
 * Nothing else leaves: no track ids, no other players, no run details.
 */
export function playerPath(
  frames: TrackingFrame[],
  labels: TrackLabel[],
  playerId: string,
  run: { youtubeOffsetSec: number; width: number; height: number },
  range: { fromSec: number; toSec: number },
): PathPoint[] {
  const mine = labels.filter((l) => l.playerId === playerId);
  const rect = contentRect(run.width, run.height);
  const out: PathPoint[] = [];
  for (const f of frames) {
    const t = f.t + run.youtubeOffsetSec;
    if (t < range.fromSec || t > range.toSec) continue;
    const det = f.dets.find((d) => labelAt(mine, d.track_id, f.t));
    if (!det) continue;
    const box = intoPlayerBox(det.box, rect).map(round4) as Box;
    out.push({ t: round4(t), box });
  }
  return out.sort((a, b) => a.t - b.t);
}

/** A box given as fractions of the video, moved into the 16:9 player box (`rect` from `contentRect`). */
export function intoPlayerBox(box: Box, rect: { x: number; y: number; w: number; h: number }): Box {
  return [rect.x + box[0] * rect.w, rect.y + box[1] * rect.h, box[2] * rect.w, box[3] * rect.h];
}

/** Whether a player has a labelled track at some moment in a file-time range (no frames read). */
export function labelledIn(labels: TrackLabel[], playerId: string, fromT: number, toT: number): boolean {
  return labels.some((l) => l.playerId === playerId && l.startT <= toT && l.endT >= fromT);
}

/** A box on a path at YouTube time t, interpolated between points up to `maxGapSec` apart. */
export function boxOnPath(path: PathPoint[], t: number, maxGapSec = 0.6): Box | null {
  // The last point at or before t, by binary search (called every animation frame).
  let lo = 0;
  let hi = path.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (path[mid]!.t <= t) lo = mid + 1;
    else hi = mid;
  }
  const before = lo > 0 ? path[lo - 1]! : null;
  const after = before && before.t === t ? before : (path[lo] ?? null);
  if (before && after && after.t - before.t <= maxGapSec) {
    if (after.t === before.t) return before.box;
    const k = (t - before.t) / (after.t - before.t);
    return before.box.map((v, i) => v + (after!.box[i]! - v) * k) as Box;
  }
  const near = [before, after].filter((x) => x && Math.abs(x.t - t) <= maxGapSec / 2) as Array<{ t: number; box: Box }>;
  return near.sort((a, b) => Math.abs(a.t - t) - Math.abs(b.t - t))[0]?.box ?? null;
}

/**
 * Following a player on the whole film: their boxes in these frames, in the 16:9 player box, leaving out the
 * moments they are off the field (`in-play.ts`), so the camera eases out while they stand on the sideline.
 */
export function followPath(frames: OverlayFrame[], playerId: string, rect: { x: number; y: number; w: number; h: number }): PathPoint[] {
  const out: PathPoint[] = [];
  for (const f of frames) {
    const b = f.boxes.find((x) => x.playerId === playerId && !x.offField);
    if (b) out.push({ t: f.t, box: intoPlayerBox(b.box, rect) });
  }
  return out.sort((a, b) => a.t - b.t);
}

export type FollowStatus = "following" | "off-field" | "not-in-shot";

/** What the followed player is doing at YouTube time t: on the field, on the sideline, or not tracked here. */
export function followStatus(frames: OverlayFrame[], playerId: string, t: number, maxGapSec = 0.6): FollowStatus {
  let best: { dt: number; offField: boolean } | null = null;
  for (const f of frames) {
    const dt = Math.abs(f.t - t);
    if (dt > maxGapSec || (best && dt >= best.dt)) continue;
    const b = f.boxes.find((x) => x.playerId === playerId);
    if (b) best = { dt, offField: b.offField === true };
  }
  return !best ? "not-in-shot" : best.offField ? "off-field" : "following";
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

/** Closest zoom for placing field anchors: an eighth of the picture fills the player. */
export const MIN_ZOOM_SIZE = 1 / 8;

/**
 * Zoom by `factor` (below 1 zooms in) around a point of the view (`at`, fractions of what is on screen now),
 * keeping that point under the pointer, as maps do. Never past the picture's edges or `minSize`.
 */
export function zoomCropAt(crop: Crop, at: readonly [number, number], factor: number, minSize = MIN_ZOOM_SIZE): Crop {
  const size = clamp(crop.size * factor, minSize, 1);
  const fx = crop.x + at[0] * crop.size;
  const fy = crop.y + at[1] * crop.size;
  return { x: clamp(fx - at[0] * size, 0, 1 - size), y: clamp(fy - at[1] * size, 0, 1 - size), size };
}

/**
 * CSS transform (with transform-origin 0 0) that shows `crop` of an element filling its container.
 * `fit` scales an element laid out at another size down to the container first: the YouTube embed is
 * laid out large, so YouTube serves a stream sharp enough to zoom into.
 */
/**
 * The `--ui-scale` a zoomed stage sets for what is drawn on it at a fixed size on screen (name tags, mark
 * dots, box borders): the stage is laid out `1 / fit` times larger and scaled by `fit / crop.size`, so
 * without it an 11 px tag shows at 4 px when zoomed in a little.
 */
export function stageUiScale(crop: Crop, fit = 1): number {
  return crop.size / fit;
}

export function cropTransform(crop: Crop, fit = 1): string {
  const s = fit / crop.size;
  return `scale(${s}) translate(${-crop.x * 100}%, ${-crop.y * 100}%)`;
}
