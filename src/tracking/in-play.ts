/**
 * Who is in play: the people on the field at each moment, from where their feet are on the mapped field.
 * People on the sideline (the bench, the next line waiting, someone walking the line) are not tracked for
 * the overlay, the numbers or Follow. Pure, so the rules are tested without a video.
 *
 * At a moment a person is in play when their feet are inside the lines, or they are out only briefly:
 * - stepping out and back (a catch, a dive, chasing the disc) within `STEP_OUT_SEC`, however far, up to the
 *   distance a mapping can be trusted (`MAX_EXCURSION_M`);
 * - within `IN_PLAY_MARGIN_M` of the lines no longer than `STEP_OUT_SEC` from being inside (walking off
 *   after the point, just before stepping on).
 * Someone who stands close to the lines but never steps in is never in play. Frames with no field mapping
 * cannot be judged: everyone there counts (`null`).
 *
 * At most `MAX_ON_FIELD` people are in play at once (7 a side): above that, named players first, then the
 * people in play the longest in that drone shot (`sceneCuts`).
 */
import { apply, feet, type FieldSpec, type FrameMapping } from "./field";
import type { TrackingFrame } from "./schema";

/** Feet this far outside the lines still count, right around being inside: a step out of bounds. */
export const IN_PLAY_MARGIN_M = 2;
/** Out of bounds this long and back still counts as in play. */
export const STEP_OUT_SEC = 3;
/** Farther out than this is a mapping or detection error, never play. */
export const MAX_EXCURSION_M = 8;
/** Seven a side. */
export const MAX_ON_FIELD = 14;

export interface InPlayOptions {
  /** Tracks hidden as Not a player: never in play. */
  hidden?: ReadonlySet<number>;
  /** Tracks named as a player at some point: kept first when there are more than `maxOnField`. */
  named?: ReadonlySet<number>;
  /** Scene cuts (file time): the time in play that decides who is kept is counted per shot. */
  sceneCuts?: readonly number[];
  maxOnField?: number;
}

/** How far outside the field's lines a point is, metres; 0 inside. */
export function outsideBy(field: FieldSpec, [x, y]: readonly [number, number]): number {
  const dx = Math.max(-x, x - field.length, 0);
  const dy = Math.max(-y, y - field.width, 0);
  return Math.hypot(dx, dy);
}

interface Sample {
  k: number;
  t: number;
  /** Metres outside the lines. */
  out: number;
}

const shotOf = (cuts: readonly number[], t: number) => {
  let n = 0;
  for (const c of cuts) if (c <= t) n++;
  return n;
};

/**
 * For each frame, the tracks in play, or null where the frame has no field mapping (cannot be judged).
 * `fieldFor` gives the field a mapping was anchored on.
 */
export function inPlayByFrame(
  frames: readonly TrackingFrame[],
  mappings: readonly (FrameMapping | null)[],
  fieldFor: (mapping: FrameMapping) => FieldSpec | null,
  { hidden, named, sceneCuts = [], maxOnField = MAX_ON_FIELD }: InPlayOptions = {},
): (Set<number> | null)[] {
  // Each track's mapped samples, in time order.
  const samples = new Map<number, Sample[]>();
  const judged: boolean[] = frames.map(() => false);
  for (const [k, frame] of frames.entries()) {
    const m = mappings[k];
    const field = m ? fieldFor(m) : null;
    if (!m || !field) continue;
    judged[k] = true;
    for (const det of frame.dets) {
      if (hidden?.has(det.track_id)) continue;
      const p = apply(m.homography, feet(det.box));
      if (!p) continue;
      const list = samples.get(det.track_id) ?? [];
      list.push({ k, t: frame.t, out: outsideBy(field, p) });
      samples.set(det.track_id, list);
    }
  }

  const playing: Set<number>[] = frames.map(() => new Set());
  // Seconds in play per track and shot, to decide who stays when there are too many.
  const playedSec = new Map<string, number>();
  for (const [trackId, list] of samples) {
    list.sort((a, b) => a.t - b.t);
    // The nearest moments inside the lines before and after each sample.
    const prevIn: number[] = [];
    const nextIn: number[] = [];
    let last = -Infinity;
    for (const s of list) {
      if (s.out === 0) last = s.t;
      prevIn.push(last);
    }
    let next = Infinity;
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i]!.out === 0) next = list[i]!.t;
      nextIn[i] = next;
    }
    for (const [i, s] of list.entries()) {
      const before = s.t - prevIn[i]!;
      const after = nextIn[i]! - s.t;
      const inPlay =
        s.out === 0 ||
        (s.out <= MAX_EXCURSION_M && before + after <= STEP_OUT_SEC) ||
        (s.out <= IN_PLAY_MARGIN_M && Math.min(before, after) <= STEP_OUT_SEC);
      if (!inPlay) continue;
      playing[s.k]!.add(trackId);
      const dt = i + 1 < list.length ? Math.min(list[i + 1]!.t - s.t, 1) : 0;
      const key = `${trackId}:${shotOf(sceneCuts, s.t)}`;
      playedSec.set(key, (playedSec.get(key) ?? 0) + dt);
    }
  }

  return frames.map((frame, k) => {
    if (!judged[k]) return null;
    const here = playing[k]!;
    if (here.size <= maxOnField) return here;
    const shot = shotOf(sceneCuts, frame.t);
    const rank = (id: number) => playedSec.get(`${id}:${shot}`) ?? 0;
    const keep = [...here]
      .sort((a, b) => Number(named?.has(b) ?? false) - Number(named?.has(a) ?? false) || rank(b) - rank(a) || a - b)
      .slice(0, maxOnField);
    return new Set(keep);
  });
}

/** The frames with only the people in play left in them (frames that cannot be judged keep everyone). */
export function onlyInPlay(frames: readonly TrackingFrame[], inPlay: readonly (Set<number> | null)[]): TrackingFrame[] {
  return frames.map((f, k) => {
    const set = inPlay[k];
    return set ? { ...f, dets: f.dets.filter((d) => set.has(d.track_id)) } : f;
  });
}
