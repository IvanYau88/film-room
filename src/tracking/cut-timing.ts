/**
 * Was a cut well timed? After Iwashita, Ding and Fujii's VTCS (arXiv 2508.17611, "Evaluating Movement Initiation
 * Timing in Ultimate Frisbee via Temporal Counterfactuals"): replay the cut as if the cutter had gone up to a
 * second earlier or later, moving their marker with them and leaving everyone else where they were, and compare
 * how open the cutter got in the real cut with the best of the replays.
 *
 * Their space value is a full pitch-control model; ours is simpler: how far the cutter is from the nearest
 * opponent (fully open at OPEN_M), weighted down with distance from the disc. A rough grade for the coach to
 * look at, like the cuts themselves.
 */
import type { Vec2 } from "./field";
import type { Team } from "./field-metrics";

export interface TimedPoint {
  t: number;
  p: Vec2;
}

/** Each track's smoothed path pieces, time-ordered, no two overlapping. */
export type Paths = ReadonlyMap<number, readonly (readonly TimedPoint[])[]>;

export interface TimingParams {
  /** Shifts tried either side of the real start, seconds, and the step between them. */
  maxShiftSec: number;
  stepSec: number;
  /** How long after the start the cut's value is looked at, and the window it is averaged over, seconds. */
  lookSec: number;
  averageSec: number;
  /** Metres from the nearest opponent at which the cutter counts as fully open. */
  openM: number;
  /** Metres from the disc at which a position is worth nothing (a throw that long is not on). */
  discRangeM: number;
  /** The real cut is "on time" if it is within this much of the best replay (value runs 0 to 1). */
  onTimeMargin: number;
  /** Seconds before the start the cutter's jogging velocity is averaged over, for a delayed replay. */
  approachSec: number;
}

export const DEFAULT_TIMING: TimingParams = {
  maxShiftSec: 1,
  stepSec: 0.2,
  lookSec: 3,
  averageSec: 1,
  openM: 6,
  discRangeM: 60,
  onTimeMargin: 0.05,
  approachSec: 1,
};

export type TimingGrade = "on-time" | "early" | "late";

export interface CutTiming {
  grade: TimingGrade;
  /** Real value minus the best replay's: 0 or above when the real timing was the best tried. */
  score: number;
  /** The shift of the best replay, seconds: negative is earlier, positive later; 0 when the real one won. */
  bestShiftSec: number;
  /** The opponent nearest the cutter at the start, moved with them in the replays. */
  markerTrackId: number;
}

/** Where a track was at t, between its two nearest points; null outside its pieces. */
export function positionAt(pieces: readonly (readonly TimedPoint[])[] | undefined, t: number): Vec2 | null {
  for (const piece of pieces ?? []) {
    const first = piece[0];
    const last = piece.at(-1);
    if (!first || !last || t < first.t || t > last.t) continue;
    let lo = 0;
    let hi = piece.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (piece[mid]!.t <= t) lo = mid;
      else hi = mid;
    }
    const a = piece[lo]!;
    const b = piece[hi]!;
    const f = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0;
    return [a.p[0] + (b.p[0] - a.p[0]) * f, a.p[1] + (b.p[1] - a.p[1]) * f];
  }
  return null;
}

type Track = (t: number) => Vec2 | null;

/**
 * A track's position at t had it started its move at t0 + shift instead of t0 (their Eqs. 1 and 2). Earlier:
 * the path from t0 is played `shift` sooner from wherever the player was then. Later: they carry on at
 * `approach` (their velocity before t0) until t0 + shift, then run the real path from there.
 */
export function shifted(track: Track, t0: number, shift: number, approach: Vec2): Track {
  if (shift < 0) {
    const from = track(t0 + shift);
    const start = track(t0);
    return (t) => {
      if (t <= t0 + shift) return track(t);
      const p = track(t - shift);
      return p && from && start ? [p[0] + from[0] - start[0], p[1] + from[1] - start[1]] : null;
    };
  }
  if (shift > 0) {
    const start = track(t0);
    return (t) => {
      if (t <= t0) return track(t);
      if (!start) return null;
      if (t <= t0 + shift) return [start[0] + approach[0] * (t - t0), start[1] + approach[1] * (t - t0)];
      const p = track(t - shift);
      return p ? [p[0] + approach[0] * shift, p[1] + approach[1] * shift] : null;
    };
  }
  return track;
}

/** Mean velocity over the `sec` before t0, from the track's positions; [0, 0] when unknown. */
export function approachVelocity(track: Track, t0: number, sec: number): Vec2 {
  const a = track(t0 - sec);
  const b = track(t0);
  return a && b ? [(b[0] - a[0]) / sec, (b[1] - a[1]) / sec] : [0, 0];
}

const dist = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export interface TimingInput {
  trackId: number;
  startT: number;
  paths: Paths;
  teams: ReadonlyMap<number, Team | null>;
  /** Where the disc was at t (with whoever holds it, or in the air), or null when unknown. */
  disc?: (t: number) => Vec2 | null;
  params?: TimingParams;
}

/** How a cut's timing compares with the same cut up to a second earlier or later; null when it cannot be judged. */
export function cutTiming({ trackId, startT, paths, teams, disc = () => null, params = DEFAULT_TIMING }: TimingInput): CutTiming | null {
  const team = teams.get(trackId);
  if (!team) return null;
  const at = (id: number): Track => (t) => positionAt(paths.get(id), t);
  const me = at(trackId);
  const start = me(startT);
  if (!start) return null;
  const opponents = [...paths.keys()].filter((id) => {
    const other = teams.get(id);
    return other && other !== team;
  });
  let marker: number | null = null;
  let markerDist = Infinity;
  for (const id of opponents) {
    const p = at(id)(startT);
    if (p && dist(p, start) < markerDist) {
      marker = id;
      markerDist = dist(p, start);
    }
  }
  if (marker === null) return null;
  const others = opponents.filter((id) => id !== marker).map(at);

  const value = (cutter: Track, mark: Track, t: number): number | null => {
    const p = cutter(t);
    if (!p) return null;
    let nearest = Infinity;
    for (const o of [mark, ...others]) {
      const q = o(t);
      if (q) nearest = Math.min(nearest, dist(p, q));
    }
    if (!Number.isFinite(nearest)) return null;
    const open = Math.min(nearest / params.openM, 1);
    const d = disc(t);
    const weight = d ? Math.max(0, 1 - dist(p, d) / params.discRangeM) : 1;
    return open * weight;
  };

  const steps = Math.round(params.averageSec / params.stepSec);
  const scenario = (shift: number): number | null => {
    const cutter = shifted(me, startT, shift, approachVelocity(me, startT, params.approachSec));
    const markTrack = at(marker!);
    const mark = shifted(markTrack, startT, shift, approachVelocity(markTrack, startT, params.approachSec));
    const frames: (number | null)[] = [];
    for (let t = startT; t <= startT + params.lookSec + params.averageSec + 1e-9; t += params.stepSec) frames.push(value(cutter, mark, t));
    // The best one-second stretch after the start (their V_scenario), over stretches with at least half their values.
    let best: number | null = null;
    for (let k = 0; k + steps <= frames.length; k++) {
      const window = frames.slice(k, k + steps).filter((v): v is number => v !== null);
      if (window.length * 2 < steps) continue;
      const mean = window.reduce((s, v) => s + v, 0) / window.length;
      if (best === null || mean > best) best = mean;
    }
    return best;
  };

  const real = scenario(0);
  if (real === null) return null;
  let bestAlt = -Infinity;
  let bestShift = 0;
  const n = Math.round(params.maxShiftSec / params.stepSec);
  for (let k = -n; k <= n; k++) {
    if (k === 0) continue;
    const shift = k * params.stepSec;
    const v = scenario(shift);
    // Prefer the smaller shift on a tie, so a flat stretch does not read as "a second late".
    if (v !== null && (v > bestAlt + 1e-9 || (Math.abs(v - bestAlt) <= 1e-9 && Math.abs(shift) < Math.abs(bestShift)))) {
      bestAlt = v;
      bestShift = shift;
    }
  }
  if (!Number.isFinite(bestAlt)) return null;
  const score = real - bestAlt;
  if (score >= -params.onTimeMargin) return { grade: "on-time", score, bestShiftSec: 0, markerTrackId: marker };
  return {
    grade: bestShift < 0 ? "late" : "early",
    score,
    bestShiftSec: Math.round(bestShift * 10) / 10,
    markerTrackId: marker,
  };
}
