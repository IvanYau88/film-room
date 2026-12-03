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
  /** Boxes the coach could not tell were people: neither taught as a person nor as background. */
  unsure: CheckBox[];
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
  /** `shot`: which drone shot the frame is in (scene cuts before it), so the tracker holds out whole shots. */
  frames: { t: number; shot: number; boxes: CheckBox[]; unsure: CheckBox[] }[];
}

export function trainingLabels(
  youtubeId: string,
  video: TrainingLabels["video"],
  checks: readonly DetectorCheck[],
  offsetSec: number,
  sceneCuts: readonly number[] = [],
): TrainingLabels {
  return {
    format: "film-room-detector-labels",
    version: 1,
    youtubeId,
    video,
    frames: checks.map((c) => {
      const t = Math.round((c.t - offsetSec) * 1e4) / 1e4;
      return { t, shot: sceneCuts.filter((cut) => cut <= t).length, boxes: c.boxes, unsure: c.unsure };
    }),
  };
}

/**
 * Where checking a frame teaches the detector most: moments the tracker's own record suggests it struggled. A
 * track starting or ending in the middle of a shot, away from the picture's edge, is usually a player the
 * detector lost (or a false box appearing); a track only a moment long is usually a flicker. Each such end
 * scores the seconds around it, and the busiest moments are picked, spread out: at most `perShot` from one
 * shot, at least `apartSec` apart, and away from frames already checked.
 */
export interface SuggestedFrame {
  /** File time. */
  t: number;
  /** How many track starts, ends and flickers are within a second of it. */
  signals: number;
}

export interface SuggestTrack {
  trackId: number;
  firstT: number;
  lastT: number;
  firstBox: CheckBox;
  lastBox: CheckBox;
}

const EDGE = 0.03;
const NEAR_CUT_SEC = 1.5;
const FLICKER_SEC = 1.5;
const WINDOW_SEC = 1;

export function suggestCheckFrames(
  tracks: readonly SuggestTrack[],
  sceneCuts: readonly number[],
  span: readonly [number, number],
  hidden: ReadonlySet<number>,
  checked: readonly number[],
  {
    count = 12,
    perShot = 3,
    apartSec = 2,
    include = () => true,
  }: { count?: number; perShot?: number; apartSec?: number; include?: (t: number) => boolean } = {},
): SuggestedFrame[] {
  const edges = [span[0], ...sceneCuts.filter((c) => c > span[0] && c < span[1]), span[1]];
  const nearCut = (t: number) => edges.some((e) => Math.abs(t - e) < NEAR_CUT_SEC);
  const atEdge = (b: CheckBox) => b[0] < EDGE || b[1] < EDGE || b[0] + b[2] > 1 - EDGE || b[1] + b[3] > 1 - EDGE;
  const events: number[] = [];
  for (const tr of tracks) {
    if (hidden.has(tr.trackId)) continue;
    if (tr.lastT - tr.firstT < FLICKER_SEC) {
      if (!nearCut(tr.firstT)) events.push((tr.firstT + tr.lastT) / 2);
      continue;
    }
    if (!nearCut(tr.firstT) && !atEdge(tr.firstBox)) events.push(tr.firstT);
    if (!nearCut(tr.lastT) && !atEdge(tr.lastBox)) events.push(tr.lastT);
  }
  events.sort((a, b) => a - b);
  // Candidate moments: each event, scored by the events within a second of it.
  const candidates = events
    .map((t) => ({ t, signals: events.filter((u) => Math.abs(u - t) <= WINDOW_SEC).length }))
    .filter((c) => include(c.t) && !nearCut(c.t))
    .sort((a, b) => b.signals - a.signals || a.t - b.t);
  const shotOf = (t: number) => edges.filter((e) => e <= t).length - 1;
  const perShotCount = new Map<number, number>();
  const picked: SuggestedFrame[] = [];
  for (const c of candidates) {
    if (picked.length >= count) break;
    const shot = shotOf(c.t);
    if ((perShotCount.get(shot) ?? 0) >= perShot) continue;
    if ([...picked.map((p) => p.t), ...checked].some((t) => Math.abs(t - c.t) < apartSec)) continue;
    picked.push(c);
    perShotCount.set(shot, (perShotCount.get(shot) ?? 0) + 1);
  }
  return picked.sort((a, b) => a.t - b.t);
}

/**
 * Why the video leaves a person out, for the frame checker (which shows everyone the tracker found):
 * "hidden" for a track the coach marked Not a player or the tracker tagged off the field (the overlay drops it),
 * "not-in-play" for someone the field mapping puts off the field at that moment (`in-play.ts`).
 */
export type HiddenReason = "hidden" | "not-in-play";

export function hiddenReasons(
  all: readonly { trackId: number }[],
  shown: readonly { trackId: number; offField?: boolean }[] | null,
): Map<number, HiddenReason> {
  const out = new Map<number, HiddenReason>();
  // No overlay frame to compare with: nothing can be said, so nothing is marked.
  if (!shown) return out;
  const onVideo = new Map(shown.map((b) => [b.trackId, b.offField === true]));
  for (const { trackId } of all) {
    const off = onVideo.get(trackId);
    if (off === undefined) out.set(trackId, "hidden");
    else if (off) out.set(trackId, "not-in-play");
  }
  return out;
}
