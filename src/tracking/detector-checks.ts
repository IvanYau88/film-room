/**
 * Frames the coach checked for training the person detector (`detector_checks`). A checked frame is ground
 * truth: every person in it is boxed. The tracker's misses are added and its false boxes removed, so training
 * on it teaches what the tracker gets wrong, not what it already does.
 */
export type CheckBox = [number, number, number, number];

export interface DetectorCheck {
  id: string;
  /** YouTube time of the tracking frame that was checked. */
  t: number;
  boxes: CheckBox[];
  added: number;
  removed: number;
}

/** A box the coach drew from two corners, as [x, y, w, h] inside the picture, or null when too small to be a person. */
export function boxFromCorners(a: readonly [number, number], b: readonly [number, number], minSize = 0.004): CheckBox | null {
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  const x0 = clamp(Math.min(a[0], b[0]));
  const y0 = clamp(Math.min(a[1], b[1]));
  const x1 = clamp(Math.max(a[0], b[0]));
  const y1 = clamp(Math.max(a[1], b[1]));
  if (x1 - x0 < minSize || y1 - y0 < minSize) return null;
  return [x0, y0, x1 - x0, y1 - y0];
}

/** The training labels for a tracker: each checked frame on the file clock, with its person boxes. */
export interface TrainingLabels {
  format: "film-room-detector-labels";
  version: 1;
  youtubeId: string;
  /** The video these frames are from, as the current tracking knows it, to check the right file is used. */
  video: { width: number; height: number; durationSec: number | null };
  frames: { t: number; boxes: CheckBox[] }[];
}

export function trainingLabels(
  youtubeId: string,
  video: TrainingLabels["video"],
  checks: readonly DetectorCheck[],
  offsetSec: number,
): TrainingLabels {
  return {
    format: "film-room-detector-labels",
    version: 1,
    youtubeId,
    video,
    frames: checks.map((c) => ({ t: Math.round((c.t - offsetSec) * 1e4) / 1e4, boxes: c.boxes })),
  };
}
