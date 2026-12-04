/**
 * Cuts: a player without the disc breaking into a run. The rule is the one Iwashita, Ding and Fujii used on
 * drone footage of ultimate (arXiv 2508.17611, Nagoya/RIKEN; code MIT): acceleration of at least 4 m/s²,
 * pointing within 90° of the way the player is already moving, and no disc in the player's hands for the 2 s
 * before. Their reviewers kept 310 of 455 such candidates as real cuts, so these are drafts for the coach.
 *
 * Works on field positions (metres), so it needs a field mapping (`field-load.ts`). Each cut also gets a timing
 * grade (their V_timing, simplified in `cut-timing.ts`).
 */
import { apply, feet, type FieldSpec, type FrameMapping, type Vec2 } from "./field";
import { cutTiming, positionAt as positionOf, type CutTiming, type TimedPoint } from "./cut-timing";
import { dropSinglePointSpikes, smoothPath, splitAtJumps, type Team } from "./field-metrics";
import type { TrackingFrame } from "./schema";

export interface CutParams {
  /** m/s² that starts a cut. */
  minAccel: number;
  /** Largest angle between acceleration and velocity, degrees (90: speeding up or turning, not braking). */
  maxAngleDeg: number;
  /** No cut by a player who held the disc this recently, seconds. */
  quietSec: number;
  /** Half-width of the window velocity and acceleration are measured over, seconds. */
  diffHalfSec: number;
  /** A cut ends when speed falls below this share of its peak, or after maxSec. */
  endShare: number;
  maxSec: number;
  /** A cut must reach this speed (m/s) and cover this distance (m), so tracking jitter is not a cut. */
  minPeakSpeed: number;
  minDistance: number;
  /** Below this speed (m/s) a player counts as standing: a cut needs a start from slower than its peak. */
  standingSpeed: number;
}

export const DEFAULT_CUTS: CutParams = {
  minAccel: 4,
  maxAngleDeg: 90,
  quietSec: 2,
  diffHalfSec: 0.2,
  endShare: 0.6,
  maxSec: 4,
  minPeakSpeed: 3.5,
  minDistance: 3,
  standingSpeed: 2,
};

export interface Cut {
  trackId: number;
  /** File time. */
  startT: number;
  peakT: number;
  endT: number;
  peakSpeedMs: number;
  distanceM: number;
  from: Vec2;
  to: Vec2;
  /** Metres to the nearest player of the other team at the start and the end (null: teams unknown). */
  separationStartM: number | null;
  separationEndM: number | null;
  /** Was it well timed, against the same cut up to a second earlier or later (null: teams or marker unknown). */
  timing: CutTiming | null;
}

/** When a player has the disc (file time), from the throws: catch to release. */
export interface Possession {
  trackId: number;
  fromT: number;
  toT: number;
}

interface Pt {
  t: number;
  p: Vec2;
}

/** Velocity at each point from the positions diffHalfSec before and after (central difference). */
function velocities(path: Pt[], half: number): (Vec2 | null)[] {
  return path.map((pt, k) => {
    let a = k;
    let b = k;
    while (a > 0 && pt.t - path[a - 1]!.t <= half + 1e-6) a--;
    while (b < path.length - 1 && path[b + 1]!.t - pt.t <= half + 1e-6) b++;
    const dt = path[b]!.t - path[a]!.t;
    if (dt < half - 1e-6) return null;
    return [(path[b]!.p[0] - path[a]!.p[0]) / dt, (path[b]!.p[1] - path[a]!.p[1]) / dt];
  });
}

/** The cuts along one track's smoothed field path. */
export function cutsOnPath(trackId: number, path: Pt[], possession: readonly Possession[] = [], params: CutParams = DEFAULT_CUTS): Omit<Cut, "separationStartM" | "separationEndM" | "timing">[] {
  const v = velocities(path, params.diffHalfSec);
  const speed = v.map((x) => (x ? Math.hypot(x[0], x[1]) : null));
  const cos = Math.cos((params.maxAngleDeg * Math.PI) / 180);
  const held = possession.filter((p) => p.trackId === trackId);
  const cuts: Omit<Cut, "separationStartM" | "separationEndM" | "timing">[] = [];
  let k = 0;
  while (k < path.length) {
    // Acceleration from the velocities around k.
    let a = k;
    let b = k;
    while (a > 0 && path[k]!.t - path[a - 1]!.t <= params.diffHalfSec + 1e-6) a--;
    while (b < path.length - 1 && path[b + 1]!.t - path[k]!.t <= params.diffHalfSec + 1e-6) b++;
    const va = v[a];
    const vb = v[b];
    const vk = v[k];
    const dt = path[b]!.t - path[a]!.t;
    if (!va || !vb || !vk || dt <= 0) {
      k++;
      continue;
    }
    const acc: Vec2 = [(vb[0] - va[0]) / dt, (vb[1] - va[1]) / dt];
    const accMag = Math.hypot(acc[0], acc[1]);
    const sk = speed[k]!;
    const forward = sk < 0.3 || (acc[0] * vk[0] + acc[1] * vk[1]) / (accMag * sk) >= cos;
    const t = path[k]!.t;
    const holding = held.some((h) => t >= h.fromT && t - params.quietSec <= h.toT);
    if (accMag < params.minAccel || !forward || holding) {
      k++;
      continue;
    }
    // The cut runs from where the player was last slow, through its top speed, until it fades.
    let start = k;
    while (start > 0 && (speed[start - 1] ?? 0) > params.standingSpeed && t - path[start - 1]!.t <= 1) start--;
    let peak = k;
    let end = k;
    for (let j = k; j < path.length && path[j]!.t - path[start]!.t <= params.maxSec; j++) {
      const s = speed[j];
      if (s === null || s === undefined) break;
      if (s > speed[peak]!) peak = j;
      end = j;
      if (j > peak && s < params.endShare * speed[peak]!) break;
    }
    let distance = 0;
    for (let j = start + 1; j <= end; j++) distance += Math.hypot(path[j]!.p[0] - path[j - 1]!.p[0], path[j]!.p[1] - path[j - 1]!.p[1]);
    const peakSpeed = speed[peak]!;
    if (peakSpeed >= params.minPeakSpeed && distance >= params.minDistance) {
      cuts.push({
        trackId,
        startT: path[start]!.t,
        peakT: path[peak]!.t,
        endT: path[end]!.t,
        peakSpeedMs: peakSpeed,
        distanceM: distance,
        from: path[start]!.p,
        to: path[end]!.p,
      });
    }
    k = end + 1;
  }
  return cuts;
}

export interface CutsInput {
  frames: readonly TrackingFrame[];
  mappings: readonly (FrameMapping | null)[];
  field: FieldSpec;
  teams: ReadonlyMap<number, Team | null>;
  hidden?: ReadonlySet<number>;
  possession?: readonly Possession[];
  params?: CutParams;
}

/** Margin around the field within which a position still counts (metres): players run out of bounds. */
const MARGIN_M = 8;

/** Every cut in a window of frames, with how far each player got from the nearest opponent. */
export function detectCuts({ frames, mappings, field, teams, hidden, possession = [], params = DEFAULT_CUTS }: CutsInput): Cut[] {
  const paths = new Map<number, Pt[]>();
  const at = new Map<number, Map<number, Vec2>>(); // frame time -> track -> position
  for (const [k, frame] of frames.entries()) {
    const m = mappings[k];
    if (!m) continue;
    const here = new Map<number, Vec2>();
    for (const det of frame.dets) {
      if (hidden?.has(det.track_id)) continue;
      const p = apply(m.homography, feet(det.box));
      if (!p || p[0] < -MARGIN_M || p[0] > field.length + MARGIN_M || p[1] < -MARGIN_M || p[1] > field.width + MARGIN_M) continue;
      here.set(det.track_id, p);
      let list = paths.get(det.track_id);
      if (!list) {
        list = [];
        paths.set(det.track_id, list);
      }
      list.push({ t: frame.t, p });
    }
    at.set(frame.t, here);
  }
  const separation = (trackId: number, t: number): number | null => {
    const team = teams.get(trackId);
    const here = at.get(t);
    if (!team || !here) return null;
    const me = here.get(trackId);
    const others = [...here].filter(([id]) => teams.get(id) && teams.get(id) !== team).map(([, p]) => p);
    if (!me || !others.length) return null;
    return Math.min(...others.map((q) => Math.hypot(me[0] - q[0], me[1] - q[1])));
  };
  const smooth = new Map<number, TimedPoint[][]>();
  for (const [trackId, raw] of paths) {
    smooth.set(
      trackId,
      splitAtJumps(dropSinglePointSpikes(raw))
        .filter((piece) => piece.length >= 5)
        .map((piece) => smoothPath(piece)),
    );
  }
  // The disc is where its holder is (from the throws); in the air or with nobody known, it is left out.
  const disc = (t: number): Vec2 | null => {
    for (const h of possession) {
      if (t < h.fromT || t > h.toT) continue;
      const p = positionOf(smooth.get(h.trackId), t);
      if (p) return p;
    }
    return null;
  };
  const cuts: Cut[] = [];
  for (const [trackId, pieces] of smooth) {
    for (const piece of pieces) {
      for (const c of cutsOnPath(trackId, piece, possession, params)) {
        cuts.push({
          ...c,
          separationStartM: separation(trackId, c.startT),
          separationEndM: separation(trackId, c.endT),
          timing: cutTiming({ trackId, startT: c.startT, paths: smooth, teams, disc }),
        });
      }
    }
  }
  return cuts.sort((a, b) => a.startT - b.startT);
}

/** Seconds a thrower may have held the disc before releasing it (a stall count is 10). */
const HELD_BEFORE_RELEASE_SEC = 6;
/** Seconds a receiver counts as holding the disc after the catch, when no next throw says when they let go. */
const HELD_AFTER_CATCH_SEC = 4;

/**
 * Who had the disc when, from the disc flights: each thrower in the seconds before their release and each
 * receiver after their catch. The coach's thrower picks (`thrower_picks`) take the place of the tracker's guess.
 */
export function possessionFromFlights(
  flights: readonly { flight_id: number; first_t: number; last_t: number; thrower_track_id: number | null; receiver_track_id: number | null; release?: { t: number } }[],
  picks: Readonly<Record<string, number | { playerId: string }>> = {},
): Possession[] {
  const out: Possession[] = [];
  for (const f of flights) {
    // A thrower set from the roster has no track here: nobody is credited with the disc before that release.
    const pick = picks[String(f.flight_id)];
    const thrower = typeof pick === "object" ? null : (pick ?? f.thrower_track_id);
    const release = f.release?.t ?? f.first_t;
    if (thrower !== null && thrower !== undefined) out.push({ trackId: thrower, fromT: release - HELD_BEFORE_RELEASE_SEC, toT: release });
    if (f.receiver_track_id !== null) out.push({ trackId: f.receiver_track_id, fromT: f.last_t, toT: f.last_t + HELD_AFTER_CATCH_SEC });
  }
  return out;
}
