/**
 * Track labels: which roster player a tracked box is, over a range of file time.
 *
 * Labels are per (run, track, time range) rather than per track, so an ID swap in a tight stack can be
 * fixed by relabelling only from the swap on. A track never continues across a scene cut, so a label
 * never needs to either.
 */

/** [x, y, w, h], top-left, normalized 0 to 1 (tracking schema v1). */
export type Box = [number, number, number, number];

export interface TrackEnds {
  trackId: number;
  firstT: number;
  lastT: number;
  firstBox: Box;
  lastBox: Box;
  /** Torso-colour estimate from the worker; never ground truth. */
  team: "A" | "B" | "unknown" | null;
}

export interface TrackLabel {
  id: string;
  trackId: number;
  playerId: string;
  startT: number;
  endT: number;
}

/** The label of a track at file time t, if any. */
export function labelAt(labels: TrackLabel[], trackId: number, t: number): TrackLabel | undefined {
  return labels.find((l) => l.trackId === trackId && l.startT <= t && t <= l.endT);
}

export interface LabelChange {
  remove: string[];
  update: Array<{ id: string; startT: number; endT: number }>;
  add: Array<{ startT: number; endT: number; playerId: string }>;
}

/** Shortest piece a trimmed or split label may keep; smaller leftovers are dropped. */
const MIN_PIECE_SEC = 0.05;

/**
 * Set (or clear, with playerId null) the label of one track over [startT, endT].
 * `existing` are that track's labels. Overlapped labels are trimmed, split or removed, so a track has at
 * most one label at any time.
 */
export function planLabel(
  existing: TrackLabel[],
  range: { startT: number; endT: number },
  playerId: string | null,
): LabelChange {
  const { startT, endT } = range;
  const change: LabelChange = { remove: [], update: [], add: [] };
  for (const l of existing) {
    if (l.endT < startT || l.startT > endT) continue;
    const before = l.startT < startT - MIN_PIECE_SEC;
    const after = l.endT > endT + MIN_PIECE_SEC;
    if (before && after) {
      change.update.push({ id: l.id, startT: l.startT, endT: startT });
      change.add.push({ startT: endT, endT: l.endT, playerId: l.playerId });
    } else if (before) change.update.push({ id: l.id, startT: l.startT, endT: startT });
    else if (after) change.update.push({ id: l.id, startT: endT, endT: l.endT });
    else change.remove.push(l.id);
  }
  if (playerId) change.add.push({ startT, endT, playerId });
  return change;
}

export interface SuggestParams {
  /** A new track may continue one that ended at most this long before it starts. */
  maxGapSec: number;
  /** ...and at most this many box heights from where that one was last seen. */
  maxDistBoxH: number;
}

export const DEFAULT_SUGGEST: SuggestParams = { maxGapSec: 3, maxDistBoxH: 4 };

export interface Suggestion {
  playerId: string;
  /** The labelled track that ended just before, near where this one starts. */
  fromTrackId: number;
}

const center = (b: Box) => [b[0] + b[2] / 2, b[1] + b[3] / 2] as const;

/**
 * When a labelled track breaks, the tracker starts a new, unlabelled track for the same player nearby.
 * For each unlabelled track, suggest the player of the closest labelled track that ended shortly before
 * it started, near where it starts, unless that player is already labelled on another track by then.
 * Suggestions are for the coach to confirm, never applied on their own.
 */
export function suggestLabels(
  tracks: TrackEnds[],
  labels: TrackLabel[],
  sceneCuts: number[],
  params: SuggestParams = DEFAULT_SUGGEST,
): Map<number, Suggestion> {
  const out = new Map<number, Suggestion>();
  for (const t of tracks) {
    if (labelAt(labels, t.trackId, t.firstT)) continue;
    let best: { d: number; s: Suggestion } | undefined;
    for (const prev of tracks) {
      if (prev.trackId === t.trackId) continue;
      const gap = t.firstT - prev.lastT;
      if (gap <= 0 || gap > params.maxGapSec) continue;
      if (sceneCuts.some((c) => prev.lastT < c && c <= t.firstT)) continue;
      const label = labelAt(labels, prev.trackId, prev.lastT);
      if (!label) continue;
      const busy = labels.some(
        (l) => l.playerId === label.playerId && l.trackId !== prev.trackId && l.startT <= t.firstT && t.firstT <= l.endT,
      );
      if (busy) continue;
      const [ax, ay] = center(prev.lastBox);
      const [bx, by] = center(t.firstBox);
      const d = Math.hypot(ax - bx, ay - by) / Math.max(prev.lastBox[3], 1e-6);
      if (d > params.maxDistBoxH) continue;
      if (!best || d < best.d) best = { d, s: { playerId: label.playerId, fromTrackId: prev.trackId } };
    }
    if (best) out.set(t.trackId, best.s);
  }
  return out;
}
