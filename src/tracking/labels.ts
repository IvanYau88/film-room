/**
 * Track labels: which roster player a tracked box is, over a range of file time.
 *
 * Labels are per (run, track, time range) rather than per track, so an ID swap in a tight stack can be
 * fixed by relabelling only from the swap on. A track never continues across a scene cut, so a label
 * never needs to either.
 */

import type { OffFieldReason } from "./schema";

/** [x, y, w, h], top-left, normalized 0 to 1 (tracking schema v1). */
export type Box = [number, number, number, number];

export interface TrackEnds {
  trackId: number;
  firstT: number;
  lastT: number;
  firstBox: Box;
  lastBox: Box;
  /**
   * Velocity of the box centre over the track's last 0.5 s, in normalized frame units per second.
   * Missing on runs imported before it was recorded, and on tracks too short to tell.
   */
  lastVel?: [number, number] | null;
  /**
   * How the player looks (the worker's appearance vector, compared by Euclidean distance; `links.ts`).
   * Missing on runs tracked without it, and on tracks with too few clear boxes.
   */
  look?: number[] | null;
  /** How it looks over its first and last few seconds (`look` when the worker did not say). */
  firstLook?: number[] | null;
  lastLook?: number[] | null;
  /**
   * The drone's motion, for runs that recorded it (`cam`): the shot each end is in, and the homography
   * (row-major, normalized) from the shot's first frame to the frame of that end. A new track's start is
   * carried into the old track's last frame through the motion between them (`links.ts`), only within one
   * shot. Chained over a whole shot the motion drifts, so positions are never compared in the shot's
   * first frame itself. Missing on runs without camera motion, and on runs imported before it.
   */
  firstShot?: number;
  lastShot?: number;
  firstCam?: number[];
  lastCam?: number[];
  /** `lastVel` with the drone's motion over those last 0.5 s taken out, in the last frame's coordinates. */
  lastVelSteady?: [number, number] | null;
  /** Torso-colour estimate from the worker; never ground truth. */
  team: "A" | "B" | "unknown" | null;
  /**
   * Why the tracker suspects this is someone off the field. Such a track starts hidden, exactly as if the
   * coach had pressed "Not a player", and the coach can restore it. Missing when the tracker did not tag it.
   */
  offField?: OffFieldReason;
  /**
   * Jersey numbers read on the track's back, number -> how many reads (`numbers.ts`). Missing when nothing
   * was read. From the tracker's `jersey`, or added to an imported run by the numbers route.
   */
  jersey?: Record<string, number>;
}

/** When a track starts and ends (file time) and its shirt: all that most routes need, a small part of `TrackEnds`. */
export type TrackSpan = Pick<TrackEnds, "trackId" | "firstT" | "lastT" | "team">;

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

/** A player a new track may be, with how likely that is (0 to 1). */
export interface SuggestionOption {
  playerId: string;
  /** The labelled track that ended just before, near where this one starts. */
  fromTrackId: number;
  confidence: number;
}

/**
 * Who a new, unlabelled track probably is (`links.ts`). With an `alternative` the model is unsure between
 * two players and the coach is offered both; on its own the name is near certain. Either way it is only
 * ever applied by the coach.
 */
export interface Suggestion extends SuggestionOption {
  alternative?: SuggestionOption;
}
