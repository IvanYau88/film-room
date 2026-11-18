/**
 * Game numbers from players' positions on the field (`field.ts`): distance and top speed per player, and per
 * team how spread out it is, how much of the field is nearer to it than to the other team, and how open its
 * players are. All of it rests on the torso-colour team estimate and on the field mapping, so it is an
 * estimate; positions are smoothed on the field, not in the picture, before speeds are read.
 */

import { apply, feet, type FieldSpec, type FrameMapping, type Vec2 } from "./field";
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
}

interface PathPoint {
  t: number;
  p: Vec2;
}

function onField(field: FieldSpec, [x, y]: Vec2): boolean {
  return x >= -FIELD_MARGIN_M && x <= field.length + FIELD_MARGIN_M && y >= -FIELD_MARGIN_M && y <= field.width + FIELD_MARGIN_M;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Median of 5 to drop single-frame jumps, then a moving average over +-SMOOTH_HALF_SEC. */
export function smoothPath(path: PathPoint[]): PathPoint[] {
  const med = path.map((pt, k) => {
    const win = path.slice(Math.max(0, k - 2), k + 3).filter((q) => Math.abs(q.t - pt.t) <= MAX_STEP_GAP_SEC * 2);
    return { t: pt.t, p: [median(win.map((q) => q.p[0])), median(win.map((q) => q.p[1]))] as Vec2 };
  });
  return med.map((pt) => {
    const win = med.filter((q) => Math.abs(q.t - pt.t) <= SMOOTH_HALF_SEC);
    const x = win.reduce((s, q) => s + q.p[0], 0) / win.length;
    const y = win.reduce((s, q) => s + q.p[1], 0) / win.length;
    return { t: pt.t, p: [x, y] };
  });
}

/** Distance run and top speed along a smoothed path; steps across gaps or faster than MAX_SPEED_MS are left out. */
export function pathStats(path: PathPoint[]): { distanceM: number; topSpeedMs: number | null; mappedSec: number } {
  let distanceM = 0;
  let mappedSec = 0;
  for (let k = 1; k < path.length; k++) {
    const dt = path[k]!.t - path[k - 1]!.t;
    if (dt <= 0 || dt > MAX_STEP_GAP_SEC) continue;
    mappedSec += dt;
    const d = Math.hypot(path[k]!.p[0] - path[k - 1]!.p[0], path[k]!.p[1] - path[k - 1]!.p[1]);
    if (d / dt <= MAX_SPEED_MS) distanceM += d;
  }
  let top: number | null = null;
  let j = 0;
  for (let k = 0; k < path.length; k++) {
    while (j < path.length && path[j]!.t - path[k]!.t < SPEED_SPAN_SEC) j++;
    if (j >= path.length) break;
    // Only spans without a gap: every step between k and j is short.
    let gap = false;
    for (let m = k + 1; m <= j && !gap; m++) gap = path[m]!.t - path[m - 1]!.t > MAX_STEP_GAP_SEC;
    if (gap) continue;
    const dt = path[j]!.t - path[k]!.t;
    const v = Math.hypot(path[j]!.p[0] - path[k]!.p[0], path[j]!.p[1] - path[k]!.p[1]) / dt;
    if (v <= MAX_SPEED_MS && (top === null || v > top)) top = v;
  }
  return { distanceM, topSpeedMs: top, mappedSec };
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
  const hull = [...lower.slice(0, -1), ...upper.slice(0, -1)];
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

export function fieldMetrics({ frames, mappings, field, teams, hidden }: MetricsInput): FieldMetrics {
  const paths = new Map<number, PathPoint[]>();
  const sampled: { t: number; at: Map<number, Vec2> }[] = [];
  let mapped = 0;
  let nextSample = -Infinity;
  for (const [k, frame] of frames.entries()) {
    const m = mappings[k];
    if (!m) continue;
    mapped++;
    const here = new Map<number, Vec2>();
    for (const det of frame.dets) {
      if (hidden?.has(det.track_id)) continue;
      const p = apply(m.homography, feet(det.box));
      if (!p || !onField(field, p)) continue;
      here.set(det.track_id, p);
      const path = paths.get(det.track_id) ?? [];
      path.push({ t: frame.t, p });
      paths.set(det.track_id, path);
    }
    if (frame.t >= nextSample) {
      sampled.push({ t: frame.t, at: here });
      nextSample = frame.t + 1 / SAMPLE_HZ;
    }
  }

  const players: PlayerMetrics[] = [...paths.entries()]
    .map(([trackId, path]) => ({ trackId, team: teams.get(trackId) ?? null, ...pathStats(smoothPath(path)) }))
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
