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
 * And only someone who really plays: at least `DEEP_SEC` at least `DEEP_M` inside the lines within
 * `DEEP_WINDOW_SEC` either side. People standing on the sideline, a step either side of the paint (and a
 * mapping is often a metre or two off), never get that far in; everyone playing a point does. Frames with
 * no field mapping cannot be judged: everyone there counts (`null`).
 *
 * At most `MAX_ON_FIELD` people are in play at once (7 a side): above that, named players first, then the
 * people in play the longest in that drone shot (`sceneCuts`), each side on its own when shirts are known.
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
/** "Really on the field": this far inside every line... */
export const DEEP_M = 3;
/** ...for at least this long... */
export const DEEP_SEC = 1;
/** ...within this many seconds either side of the moment. */
export const DEEP_WINDOW_SEC = 20;

export interface InPlayOptions {
  /** Tracks hidden as Not a player: never in play. */
  hidden?: ReadonlySet<number>;
  /** Tracks named as a player at some point: kept first when there are more than `maxOnField`. */
  named?: ReadonlySet<number>;
  /** Scene cuts (file time): the time in play that decides who is kept is counted per shot. */
  sceneCuts?: readonly number[];
  maxOnField?: number;
  /**
   * Each track's shirt team. With it each team keeps its own half of the places: only our players are named, so
   * without it our named players on the sideline take the places of the other team's players on the field.
   */
  teams?: ReadonlyMap<number, string | null>;
}

/** How far inside the field's lines a point is, to the nearest line, metres; negative outside. */
export function insideBy(field: FieldSpec, [x, y]: readonly [number, number]): number {
  const out = outsideBy(field, [x, y]);
  return out > 0 ? -out : Math.min(x, field.length - x, y, field.width - y);
}

/** How far outside the field's lines a point is, metres; 0 inside. */
export function outsideBy(field: FieldSpec, [x, y]: readonly [number, number]): number {
  const dx = Math.max(-x, x - field.length, 0);
  const dy = Math.max(-y, y - field.width, 0);
  return Math.hypot(dx, dy);
}

/**
 * Where one person's feet are against the lines in one mapped frame, as the bits `inPlayFromFeet` asks about.
 * A code is one byte, so a film's worth can be kept (`field-cache.ts`) without the boxes or the mappings.
 */
export const FOOT = {
  /** The feet map to a point of the field's plane; without it the person is not judged in this frame. */
  mapped: 1,
  /** Inside the lines. */
  inside: 2,
  /** Within `IN_PLAY_MARGIN_M` of the lines (inside counts). */
  near: 4,
  /** Within `MAX_EXCURSION_M` of the lines (inside counts). */
  reach: 8,
  /** At least `DEEP_M` inside the lines. */
  deep: 16,
} as const;

/** One frame's people for `inPlayFromFeet`: every box of the frame in its order, with its code. */
export interface FrameFeet {
  t: number;
  ids: ArrayLike<number>;
  codes: ArrayLike<number>;
}

/** The code of a box in a frame mapped onto `field` (`FOOT`). */
export function footCode(mapping: FrameMapping, field: FieldSpec, box: readonly [number, number, number, number]): number {
  const p = apply(mapping.homography, feet(box));
  if (!p) return 0;
  const out = outsideBy(field, p);
  return (
    FOOT.mapped |
    (out === 0 ? FOOT.inside : 0) |
    (out <= IN_PLAY_MARGIN_M ? FOOT.near : 0) |
    (out <= MAX_EXCURSION_M ? FOOT.reach : 0) |
    (insideBy(field, p) >= DEEP_M ? FOOT.deep : 0)
  );
}

/** Everyone in a mapped frame with their code. */
export function frameFeet(frame: TrackingFrame, mapping: FrameMapping, field: FieldSpec): FrameFeet {
  return { t: frame.t, ids: frame.dets.map((d) => d.track_id), codes: frame.dets.map((d) => footCode(mapping, field, d.box)) };
}

interface Sample {
  k: number;
  t: number;
  code: number;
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
  options: InPlayOptions = {},
): (Set<number> | null)[] {
  return inPlayFromFeet(
    frames.map((frame, k) => {
      const m = mappings[k];
      const field = m ? fieldFor(m) : null;
      return m && field ? frameFeet(frame, m, field) : null;
    }),
    options,
  );
}

/** `inPlayByFrame` from each frame's codes (null: a frame with no field mapping), in time order. */
export function inPlayFromFeet(
  frames: readonly (FrameFeet | null)[],
  { hidden, named, sceneCuts = [], maxOnField = MAX_ON_FIELD, teams }: InPlayOptions = {},
): (Set<number> | null)[] {
  // Each track's mapped samples, in time order.
  const samples = new Map<number, Sample[]>();
  for (const [k, frame] of frames.entries()) {
    if (!frame) continue;
    for (let d = 0; d < frame.ids.length; d++) {
      const trackId = frame.ids[d]!;
      const code = frame.codes[d]!;
      if (hidden?.has(trackId) || !(code & FOOT.mapped)) continue;
      const list = samples.get(trackId) ?? [];
      list.push({ k, t: frame.t, code });
      samples.set(trackId, list);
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
      if (s.code & FOOT.inside) last = s.t;
      prevIn.push(last);
    }
    let next = Infinity;
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i]!.code & FOOT.inside) next = list[i]!.t;
      nextIn[i] = next;
    }
    // Seconds deep inside the field, summed in time order, to ask "deep enough near this moment?" quickly.
    const deepSum: number[] = [0];
    for (const [i, s] of list.entries()) {
      const dt = i + 1 < list.length ? Math.min(list[i + 1]!.t - s.t, 1) : 0;
      deepSum.push(deepSum[i]! + (s.code & FOOT.deep ? dt : 0));
    }
    let lo = 0;
    let hi = 0;
    for (const [i, s] of list.entries()) {
      while (list[lo]!.t < s.t - DEEP_WINDOW_SEC) lo++;
      while (hi < list.length && list[hi]!.t <= s.t + DEEP_WINDOW_SEC) hi++;
      if (deepSum[hi]! - deepSum[lo]! < DEEP_SEC) continue;
      const before = s.t - prevIn[i]!;
      const after = nextIn[i]! - s.t;
      const inPlay =
        (s.code & FOOT.inside) !== 0 ||
        ((s.code & FOOT.reach) !== 0 && before + after <= STEP_OUT_SEC) ||
        ((s.code & FOOT.near) !== 0 && Math.min(before, after) <= STEP_OUT_SEC);
      if (!inPlay) continue;
      playing[s.k]!.add(trackId);
      const dt = i + 1 < list.length ? Math.min(list[i + 1]!.t - s.t, 1) : 0;
      const key = `${trackId}:${shotOf(sceneCuts, s.t)}`;
      playedSec.set(key, (playedSec.get(key) ?? 0) + dt);
    }
  }

  return frames.map((frame, k) => {
    if (!frame) return null;
    const here = playing[k]!;
    if (here.size <= maxOnField) return here;
    const shot = shotOf(sceneCuts, frame.t);
    const rank = (id: number) => playedSec.get(`${id}:${shot}`) ?? 0;
    const ranked = [...here].sort((a, b) => Number(named?.has(b) ?? false) - Number(named?.has(a) ?? false) || rank(b) - rank(a) || a - b);
    if (!teams) return new Set(ranked.slice(0, maxOnField));
    const kept = new Map<string, number>();
    const keep = ranked.filter((id) => {
      const team = teams.get(id);
      if (!team) return false;
      const n = kept.get(team) ?? 0;
      kept.set(team, n + 1);
      return n < maxOnField / 2;
    });
    // Places left over go to people whose shirt could not be read.
    const unread = ranked.filter((id) => !teams.get(id));
    keep.push(...unread.slice(0, Math.max(0, maxOnField - keep.length)));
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

/** How much of a track was in play: frames where the field was mapped, and of those, frames in play. */
export interface TrackInPlay {
  mapped: number;
  inPlay: number;
}

/** Per track, from `inPlayByFrame`'s answer for each frame (null frames cannot be judged and are skipped). */
export function trackInPlay(frames: readonly TrackingFrame[], inPlay: readonly (Set<number> | null)[]): Map<number, TrackInPlay> {
  return feetInPlay(
    frames.map((f) => f.dets.map((d) => d.track_id)),
    inPlay,
  );
}

/** `trackInPlay` from each frame's track ids alone (every box of the frame, in its order). */
export function feetInPlay(ids: readonly ArrayLike<number>[], inPlay: readonly (Set<number> | null)[]): Map<number, TrackInPlay> {
  const out = new Map<number, TrackInPlay>();
  for (const [k, frame] of ids.entries()) {
    const set = inPlay[k];
    if (!set) continue;
    for (let d = 0; d < frame.length; d++) {
      const id = frame[d]!;
      const c = out.get(id) ?? { mapped: 0, inPlay: 0 };
      c.mapped++;
      if (set.has(id)) c.inPlay++;
      out.set(id, c);
    }
  }
  return out;
}

/** A track mapped on at least this many frames and in play on fewer than `OFF_FIELD_SHARE` of them... */
export const OFF_FIELD_MIN_FRAMES = 15;
/** ...is off the field (the bench, the sideline): "Name everyone here" leaves it out. */
export const OFF_FIELD_SHARE = 0.2;

/** Tracks judged off the field for naming. Tracks never mapped are not judged. */
export function offFieldTracks(byTrack: ReadonlyMap<number, TrackInPlay>, share = OFF_FIELD_SHARE): Set<number> {
  const out = new Set<number>();
  for (const [id, c] of byTrack) if (c.mapped >= OFF_FIELD_MIN_FRAMES && c.inPlay < share * c.mapped) out.add(id);
  return out;
}
