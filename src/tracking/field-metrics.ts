/**
 * Game numbers from players' positions on the field (`field.ts`): distance and top speed per player, and per
 * team how spread out it is, how much of the field is nearer to it than to the other team, and how open its
 * players are. All of it rests on the torso-colour team estimate and on the field mapping, so it is an
 * estimate; positions are smoothed on the field, not in the picture, before speeds are read.
 */

import { apply, feet, mirrors, type FieldSpec, type FrameMapping, type Vec2 } from "./field";
import type { TrackingFrame } from "./schema";

export type Team = "A" | "B";

/** Faster than this, a step is a tracking glitch (an ID swap, a bad box), not running. */
export const MAX_SPEED_MS = 11;
/** A position this far outside the field is a mapping or detection error. */
const FIELD_MARGIN_M = 8;
/** Half-width of the moving average applied to each player's path. */
const SMOOTH_HALF_SEC = 0.3;
/** Speeds are read over at least this long, so one noisy step cannot set a top speed. */
const SPEED_SPAN_SEC = 1.0;
/**
 * Top speeds are read only where one pixel at the feet covers at most this much ground, metres. Farther
 * away (a low drone looking across the field) the box bottom's few pixels of jitter become metres, and a
 * one-second speed reading turns into noise. Distance still counts there, after smoothing.
 */
export const MAX_SPEED_RES_M = 0.25;
/**
 * A fast run starts when the speed over SPEED_SPAN_SEC reaches this (15 km/h, a common "high-speed running"
 * cutoff in team-sport tracking; there is no agreed one) and ends when it drops below FAST_RUN_END of it.
 */
export const FAST_RUN_MS = 4.17;
const FAST_RUN_END = 0.85;
/** Gaps longer than this split a path: no distance is counted across them. */
const MAX_STEP_GAP_SEC = 0.6;
const CONTROL_CELL_M = 1;
/** Rate of the per-moment samples (space control, spacing, open space). */
export const SAMPLE_HZ = 2;

export interface PlayerMetrics {
  trackId: number;
  team: Team | null;
  distanceM: number;
  topSpeedMs: number | null;
  mappedSec: number;
  /** Seconds of the path too far from the camera for a speed reading (see MAX_SPEED_RES_M). */
  coarseSec: number;
  /** Times the path jumped faster than anyone runs (an identity swap or a bad box); not counted as running. */
  jumps: number;
  /** Runs at FAST_RUN_MS or more, counted where speeds can be read (see MAX_SPEED_RES_M). */
  fastRuns: number;
}

export interface TeamMetrics {
  /** Mean area of the team's convex hull, square metres. */
  spacingM2: number | null;
  /** Mean share of the field nearer to one of this team's players than to any opponent. */
  controlShare: number | null;
  /** Mean distance from each of the team's players to the nearest opponent, metres. */
  openSpaceM: number | null;
}

export interface FieldSample {
  t: number;
  positions: { trackId: number; team: Team | null; at: Vec2 }[];
  control: Record<Team, number> | null;
}

export interface FieldMetrics {
  /** Share of the processed frames in the range that had a field mapping. */
  mappedShare: number;
  players: PlayerMetrics[];
  teams: Record<Team, TeamMetrics>;
  samples: FieldSample[];
}

export interface MetricsInput {
  frames: TrackingFrame[];
  mappings: (FrameMapping | null)[];
  field: FieldSpec;
  teams: ReadonlyMap<number, Team | null>;
  hidden?: ReadonlySet<number>;
  /** The video's size in pixels, to know how much ground a pixel covers; without it every speed counts. */
  frameSize?: { width: number; height: number };
}

export interface PathPoint {
  t: number;
  p: Vec2;
  /** Metres of ground one pixel covers at the feet here. */
  res?: number;
}

/** Metres of ground one pixel covers at this point of the frame: the larger of a pixel's step across and down. */
export function groundPerPixel(homography: FrameMapping["homography"], at: Vec2, frameSize: { width: number; height: number }): number | null {
  const p = apply(homography, at);
  const px = apply(homography, [at[0] + 1 / frameSize.width, at[1]]);
  const py = apply(homography, [at[0], at[1] + 1 / frameSize.height]);
  if (!p || !px || !py) return null;
  return Math.max(Math.hypot(px[0] - p[0], px[1] - p[1]), Math.hypot(py[0] - p[0], py[1] - p[1]));
}

function onField(field: FieldSpec, [x, y]: Vec2): boolean {
  return x >= -FIELD_MARGIN_M && x <= field.length + FIELD_MARGIN_M && y >= -FIELD_MARGIN_M && y <= field.width + FIELD_MARGIN_M;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/**
 * Median of 5 to drop single-frame jumps, then a moving average over +-SMOOTH_HALF_SEC. Neither reaches across a
 * gap that splits the path (MAX_STEP_GAP_SEC): the far side would pull a sample over ground nobody was seen on.
 */
export function smoothPath(path: PathPoint[]): PathPoint[] {
  const med = path.map((pt, k) => {
    let from = k;
    let to = k;
    while (from > 0 && k - from < 2 && path[from]!.t - path[from - 1]!.t <= MAX_STEP_GAP_SEC) from--;
    while (to < path.length - 1 && to - k < 2 && path[to + 1]!.t - path[to]!.t <= MAX_STEP_GAP_SEC) to++;
    const win = path.slice(from, to + 1);
    return { t: pt.t, p: [median(win.map((q) => q.p[0])), median(win.map((q) => q.p[1]))] as Vec2 };
  });
  // Sliding window over time-ordered `med` points for O(n) smoothing.
  const out: PathPoint[] = [];
  let lo = 0;
  let hi = 0;
  let sumX = 0;
  let sumY = 0;
  for (let k = 0; k < med.length; k++) {
    const t = med[k]!.t;
    while (hi < med.length && med[hi]!.t - t <= SMOOTH_HALF_SEC) {
      sumX += med[hi]!.p[0];
      sumY += med[hi]!.p[1];
      hi++;
    }
    while (lo < hi && t - med[lo]!.t > SMOOTH_HALF_SEC) {
      sumX -= med[lo]!.p[0];
      sumY -= med[lo]!.p[1];
      lo++;
    }
    const count = hi - lo;
    const avg: Vec2 = [sumX / count, sumY / count];
    const res = path[k]!.res;
    out.push(res === undefined ? { t, p: avg } : { t, p: avg, res });
  }
  return out;
}

/** The end of each measured step or speed span, for playback-synced running totals. */
type Reading = (t: number, metres: number, seconds: number, speed: number | null) => void;

/** Distance run and top speed along a smoothed path; steps across gaps or faster than MAX_SPEED_MS are left out. */
export function pathStats(path: PathPoint[], read?: Reading): {
  distanceM: number;
  topSpeedMs: number | null;
  mappedSec: number;
  coarseSec: number;
  fastRuns: number;
} {
  let distanceM = 0;
  let mappedSec = 0;
  let coarseSec = 0;
  const coarse = (pt: PathPoint) => pt.res !== undefined && pt.res > MAX_SPEED_RES_M;
  for (let k = 1; k < path.length; k++) {
    const dt = path[k]!.t - path[k - 1]!.t;
    if (dt <= 0 || dt > MAX_STEP_GAP_SEC) continue;
    mappedSec += dt;
    if (coarse(path[k]!) || coarse(path[k - 1]!)) coarseSec += dt;
    const d = Math.hypot(path[k]!.p[0] - path[k - 1]!.p[0], path[k]!.p[1] - path[k - 1]!.p[1]);
    const metres = d / dt <= MAX_SPEED_MS ? d : 0;
    distanceM += metres;
    read?.(path[k]!.t, metres, dt, null);
  }
  let top: number | null = null;
  let fastRuns = 0;
  let fast = false;
  let j = 0;
  for (let k = 0; k < path.length; k++) {
    while (j < path.length && path[j]!.t - path[k]!.t < SPEED_SPAN_SEC) j++;
    if (j >= path.length) break;
    // Only spans without a gap (every step between k and j is short), seen closely enough throughout.
    let gap = coarse(path[k]!);
    for (let m = k + 1; m <= j && !gap; m++) gap = path[m]!.t - path[m - 1]!.t > MAX_STEP_GAP_SEC || coarse(path[m]!);
    if (gap) {
      fast = false;
      continue;
    }
    const dt = path[j]!.t - path[k]!.t;
    const v = Math.hypot(path[j]!.p[0] - path[k]!.p[0], path[j]!.p[1] - path[k]!.p[1]) / dt;
    if (v > MAX_SPEED_MS) continue;
    read?.(path[j]!.t, 0, 0, v);
    if (top === null || v > top) top = v;
    if (!fast && v >= FAST_RUN_MS) {
      fast = true;
      fastRuns++;
    } else if (fast && v < FAST_RUN_MS * FAST_RUN_END) fast = false;
  }
  return { distanceM, topSpeedMs: top, mappedSec, coarseSec, fastRuns };
}

function stepSpeed(a: PathPoint, b: PathPoint): number {
  const dt = b.t - a.t;
  return dt > 0 ? Math.hypot(b.p[0] - a.p[0], b.p[1] - a.p[1]) / dt : Infinity;
}

/**
 * Drop isolated single-frame bad-box spikes (`A -> B -> A`) before splitting at identity swaps.
 * Without this, a one-frame glitch severs a continuous track into three pieces and counts two fake jumps.
 */
export function dropSinglePointSpikes(path: PathPoint[]): PathPoint[] {
  if (path.length < 3) return path;
  const out: PathPoint[] = [path[0]!];
  for (let k = 1; k < path.length - 1; k++) {
    const prev = out.at(-1)!;
    const cur = path[k]!;
    const next = path[k + 1]!;
    const bridgeDt = next.t - prev.t;
    const isSpike =
      stepSpeed(prev, cur) > MAX_SPEED_MS &&
      stepSpeed(cur, next) > MAX_SPEED_MS &&
      bridgeDt > 0 &&
      bridgeDt <= MAX_STEP_GAP_SEC &&
      stepSpeed(prev, next) <= MAX_SPEED_MS;
    if (!isSpike) out.push(cur);
  }
  out.push(path.at(-1)!);
  return out;
}

/**
 * Cut a raw path wherever one step is faster than anyone runs: that is the track jumping to another person
 * (an identity swap) or a bad box. Smoothing across such a jump spreads it over its neighbours, where it
 * reads as a sprint nobody ran, so each piece is smoothed and read on its own.
 */
export function splitAtJumps(path: PathPoint[]): PathPoint[][] {
  const pieces: PathPoint[][] = [];
  let cur: PathPoint[] = [];
  for (const pt of path) {
    const prev = cur.at(-1);
    if (prev && stepSpeed(prev, pt) > MAX_SPEED_MS) {
      pieces.push(cur);
      cur = [];
    }
    cur.push(pt);
  }
  if (cur.length) pieces.push(cur);
  return pieces;
}

/** `pathStats` over the pieces of a path split at jumps (after dropping single-frame spikes), added up. */
export function playerStats(path: PathPoint[], read?: Reading): ReturnType<typeof pathStats> & { jumps: number } {
  const pieces = splitAtJumps(dropSinglePointSpikes(path));
  const parts = pieces.map((p) => pathStats(smoothPath(p), read));
  const tops = parts.map((p) => p.topSpeedMs).filter((v): v is number => v !== null);
  return {
    distanceM: parts.reduce((s, p) => s + p.distanceM, 0),
    topSpeedMs: tops.length ? Math.max(...tops) : null,
    mappedSec: parts.reduce((s, p) => s + p.mappedSec, 0),
    coarseSec: parts.reduce((s, p) => s + p.coarseSec, 0),
    fastRuns: parts.reduce((s, p) => s + p.fastRuns, 0),
    jumps: pieces.length - 1,
  };
}

/** Area of the convex hull of the points (monotone chain), square metres; 0 for fewer than 3. */
export function hullArea(points: Vec2[]): number {
  if (points.length < 3) return 0;
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: Vec2, a: Vec2, b: Vec2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Vec2[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower.at(-2)!, lower.at(-1)!, p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Vec2[] = [];
  for (const p of pts.reverse()) {
    while (upper.length >= 2 && cross(upper.at(-2)!, upper.at(-1)!, p) <= 0) upper.pop();
    upper.push(p);
  }
  return polygonArea([...lower.slice(0, -1), ...upper.slice(0, -1)]);
}

/** Area in square metres of a polygon with vertices in boundary order. */
export function polygonArea(hull: readonly Vec2[]): number {
  let a = 0;
  for (let k = 0; k < hull.length; k++) {
    const p = hull[k]!;
    const q = hull[(k + 1) % hull.length]!;
    a += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(a) / 2;
}

/** Share of the field nearer to each team (nearest-player zones, sampled on a 1 m grid). */
export function spaceControl(field: FieldSpec, players: { team: Team; at: Vec2 }[]): Record<Team, number> | null {
  if (!players.some((p) => p.team === "A") || !players.some((p) => p.team === "B")) return null;
  const counts: Record<Team, number> = { A: 0, B: 0 };
  let total = 0;
  for (let x = CONTROL_CELL_M / 2; x < field.length; x += CONTROL_CELL_M) {
    for (let y = CONTROL_CELL_M / 2; y < field.width; y += CONTROL_CELL_M) {
      let best = Infinity;
      let team: Team = "A";
      for (const p of players) {
        const d = (p.at[0] - x) ** 2 + (p.at[1] - y) ** 2;
        if (d < best) {
          best = d;
          team = p.team;
        }
      }
      counts[team]++;
      total++;
    }
  }
  return { A: counts.A / total, B: counts.B / total };
}

function mean(xs: number[]): number | null {
  return xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null;
}

/** Shared projection and sampling for the Stats tab and the lighter player card response. */
export function fieldPaths({ frames, mappings, field, hidden, frameSize }: MetricsInput) {
  const paths = new Map<number, PathPoint[]>();
  const sampled: { t: number; at: Map<number, Vec2> }[] = [];
  let mapped = 0;
  let nextSample = -Infinity;
  for (const [k, frame] of frames.entries()) {
    const m = mappings[k];
    if (!m) continue;
    mapped++;
    const here = new Map<number, Vec2>();
    const mirrored = mirrors(m.homography);
    for (const det of frame.dets) {
      if (hidden?.has(det.track_id)) continue;
      const at = feet(det.box);
      const p = apply(m.homography, at);
      if (!p || !onField(field, p)) continue;
      // The way round the Map draws it (`onMapPoint`), so places add up across anchors clicked either way.
      here.set(det.track_id, mirrored ? [p[0], field.width - p[1]] : p);
      const path = paths.get(det.track_id) ?? [];
      const res = frameSize ? groundPerPixel(m.homography, at, frameSize) : null;
      path.push(res === null ? { t: frame.t, p } : { t: frame.t, p, res });
      paths.set(det.track_id, path);
    }
    if (frame.t >= nextSample) {
      sampled.push({ t: frame.t, at: here });
      nextSample = frame.t + 1 / SAMPLE_HZ;
    }
  }

  return { paths, sampled, mapped };
}

export function fieldMetrics(input: MetricsInput): FieldMetrics {
  const { frames, field, teams } = input;
  const { paths, sampled, mapped } = fieldPaths(input);
  const players: PlayerMetrics[] = [...paths.entries()]
    .map(([trackId, path]) => ({ trackId, team: teams.get(trackId) ?? null, ...playerStats(path) }))
    .sort((a, b) => b.distanceM - a.distanceM);

  const per: Record<Team, { spacing: number[]; control: number[]; open: number[] }> = {
    A: { spacing: [], control: [], open: [] },
    B: { spacing: [], control: [], open: [] },
  };
  const samples: FieldSample[] = sampled.map(({ t, at }) => {
    const positions = [...at.entries()].map(([trackId, p]) => ({ trackId, team: teams.get(trackId) ?? null, at: p }));
    const known = positions.filter((x): x is { trackId: number; team: Team; at: Vec2 } => x.team !== null);
    const control = spaceControl(field, known);
    for (const team of ["A", "B"] as const) {
      const mine = known.filter((x) => x.team === team).map((x) => x.at);
      const theirs = known.filter((x) => x.team !== team).map((x) => x.at);
      if (mine.length >= 3) per[team].spacing.push(hullArea(mine));
      if (control) per[team].control.push(control[team]);
      if (theirs.length) {
        for (const p of mine) per[team].open.push(Math.min(...theirs.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1]))));
      }
    }
    return { t, positions, control };
  });

  const teamOf = (team: Team): TeamMetrics => ({
    spacingM2: mean(per[team].spacing),
    controlShare: mean(per[team].control),
    openSpaceM: mean(per[team].open),
  });
  return {
    mappedShare: frames.length ? mapped / frames.length : 0,
    players,
    teams: { A: teamOf("A"), B: teamOf("B") },
    samples,
  };
}
