/**
 * Tactics from positions: the shape of the offence, who stands in a cutter's lane, who was open, and which
 * other moments looked the same. Everything is read while one player holds the disc at a known spot (`holdsOf` in
 * `possession.ts`), turned so the offence always attacks to the right.
 *
 * Positions only: no gaze, no hips, no calls. Estimates for a coach to look at on the film, never facts.
 */
import type { FieldSpec, Vec2 } from "./field";
import { positionAt, type Paths } from "./cut-timing";
import type { Team } from "./field-metrics";
import { defence, type End, type Hold } from "./possession";

export interface Spot {
  trackId: number;
  /** Metres, offence attacking toward larger x. */
  at: Vec2;
  v: Vec2;
}

/** One moment of a hold. */
export interface Moment {
  t: number;
  disc: Vec2;
  /** The player taken to hold the disc, when tracked. */
  holder: Spot | null;
  /** The rest of the offence. */
  offence: Spot[];
  defence: Spot[];
}

/** Moments are read this often. */
export const MOMENT_STEP_SEC = 0.2;
const VEL_HALF_SEC = 0.25;

/** A field place turned so the team attacking `attacks` goes toward larger x. */
export function turned(field: Pick<FieldSpec, "length" | "width">, attacks: End, p: Vec2): Vec2 {
  return attacks === "B" ? p : [field.length - p[0], field.width - p[1]];
}

export function momentsOf(hold: Hold, paths: Paths, teams: ReadonlyMap<number, Team | null>, field: Pick<FieldSpec, "length" | "width">): Moment[] {
  const off = [...paths.keys()].filter((id) => teams.get(id) === hold.team);
  const def = [...paths.keys()].filter((id) => teams.get(id) === defence(hold.team));
  const spot = (id: number, t: number): Spot | null => {
    const p = positionAt(paths.get(id), t);
    if (!p) return null;
    const a = positionAt(paths.get(id), t - VEL_HALF_SEC);
    const b = positionAt(paths.get(id), t + VEL_HALF_SEC);
    const at = turned(field, hold.attacks, p);
    if (!a || !b) return { trackId: id, at, v: [0, 0] };
    const [ta, tb] = [turned(field, hold.attacks, a), turned(field, hold.attacks, b)];
    return { trackId: id, at, v: [(tb[0] - ta[0]) / (2 * VEL_HALF_SEC), (tb[1] - ta[1]) / (2 * VEL_HALF_SEC)] };
  };
  const holderId = hold.holderId;
  // The thrower stays put: where they stand when they let go is where the disc was all through the hold.
  const disc = (holderId === null ? null : spot(holderId, hold.toT)?.at) ?? turned(field, hold.attacks, hold.disc);
  const out: Moment[] = [];
  for (let t = hold.fromT; t <= hold.toT + 1e-6; t += MOMENT_STEP_SEC) {
    const all = off.map((id) => spot(id, t)).filter((s) => s !== null);
    const holder = all.find((s) => s.trackId === holderId) ?? null;
    out.push({ t, disc, holder, offence: all.filter((s) => s !== holder), defence: def.map((id) => spot(id, t)).filter((s) => s !== null) });
  }
  return out;
}

export const dist = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const speed = (s: Spot) => Math.hypot(s.v[0], s.v[1]);
const mean = (xs: readonly number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
const spread = (xs: readonly number[]) => Math.sqrt(mean(xs.map((x) => (x - mean(xs)) ** 2)));

// --- Stack ------------------------------------------------------------------------------------------------

export type StackKind = "vert" | "side" | "ho" | "split" | "none";

export interface Stack {
  kind: StackKind;
  /** Who is in it, nearest the disc first (vert, side) or across the field (ho, split). */
  trackIds: number[];
  /** Metres between neighbours in it. */
  gaps: number[];
  /** Metres from the disc to its front. */
  front: number;
  /** Metres from sideline to its middle. */
  across: number;
}

/** A player level with the disc or behind it is a reset, not a cutter. */
export const DOWNFIELD_M = 4;
/** A line of cutters: this many, no wider than this across the field. */
const LINE_MIN = 4;
const LINE_SPREAD_M = 2.5;
/** A line whose middle is this near a sideline is a side stack. */
const SIDE_M = 9;
/** A ho: cutters at much the same depth, strung out at least this far across. */
const HO_DEPTH_SPREAD_M = 4.5;
const HO_WIDTH_M = 14;
/** A split: nobody in this much of the middle, cutters on both sides. */
const SPLIT_EMPTY_M = 12;

/** The offence's shape at one moment. */
export function stackAt(m: Moment, field: Pick<FieldSpec, "width">): Stack {
  const cutters = m.offence.filter((s) => s.at[0] - m.disc[0] >= DOWNFIELD_M);
  const none: Stack = { kind: "none", trackIds: [], gaps: [], front: 0, across: 0 };
  if (cutters.length < LINE_MIN) return none;
  const describe = (kind: StackKind, group: Spot[], axis: 0 | 1): Stack => {
    const s = [...group].sort((a, b) => a.at[axis] - b.at[axis]);
    return {
      kind,
      trackIds: s.map((x) => x.trackId),
      gaps: s.slice(1).map((x, k) => x.at[axis] - s[k]!.at[axis]),
      front: Math.min(...s.map((x) => x.at[0])) - m.disc[0],
      across: mean(s.map((x) => x.at[1])),
    };
  };
  // The largest group of cutters in a narrow band along the field; one may be out of it, cutting.
  const byY = [...cutters].sort((a, b) => a.at[1] - b.at[1]);
  let line: Spot[] = [];
  for (let i = 0; i < byY.length; i++) {
    for (let j = i + LINE_MIN; j <= byY.length; j++) {
      const g = byY.slice(i, j);
      if (g.length > line.length && spread(g.map((s) => s.at[1])) <= LINE_SPREAD_M) line = g;
    }
  }
  if (line.length >= LINE_MIN && Math.max(...line.map((s) => s.at[0])) - Math.min(...line.map((s) => s.at[0])) >= 5) {
    const y = mean(line.map((s) => s.at[1]));
    return describe(Math.min(y, field.width - y) <= SIDE_M ? "side" : "vert", line, 0);
  }
  const ys = byY.map((s) => s.at[1]);
  const widest = Math.max(...ys.slice(1).map((y, k) => y - ys[k]!));
  const at = ys.slice(1).findIndex((y, k) => y - ys[k]! === widest) + 1;
  if (at >= 2 && ys.length - at >= 2 && widest >= SPLIT_EMPTY_M && ys[at - 1]! < field.width / 2 && ys[at]! > field.width / 2) return describe("split", byY, 1);
  if (spread(cutters.map((s) => s.at[0])) <= HO_DEPTH_SPREAD_M && ys.at(-1)! - ys[0]! >= HO_WIDTH_M) return describe("ho", byY, 1);
  return none;
}

/** A hold's stack: the kind seen for most of it, "none" unless it is seen at least this share of the time. */
const STACK_SHARE = 0.5;

export interface HoldStack {
  kind: StackKind;
  /** Share of the hold it was seen. */
  share: number;
  meanGap: number | null;
  minGap: number | null;
  front: number | null;
  /** Metres its middle moved across the field over the hold. */
  drift: number | null;
}

export function stackOf(moments: readonly Moment[], field: Pick<FieldSpec, "width">): HoldStack {
  const seen = moments.map((m) => stackAt(m, field));
  const count = new Map<StackKind, number>();
  for (const s of seen) if (s.kind !== "none") count.set(s.kind, (count.get(s.kind) ?? 0) + 1);
  const top = [...count].sort((a, b) => b[1] - a[1])[0];
  if (!top || top[1] < STACK_SHARE * seen.length) return { kind: "none", share: top ? top[1] / seen.length : 0, meanGap: null, minGap: null, front: null, drift: null };
  const of = seen.filter((s) => s.kind === top[0]);
  const gaps = of.flatMap((s) => s.gaps);
  return {
    kind: top[0],
    share: top[1] / seen.length,
    meanGap: mean(gaps),
    minGap: mean(of.map((s) => Math.min(...s.gaps))),
    front: mean(of.map((s) => s.front)),
    drift: of.at(-1)!.across - of[0]!.across,
  };
}

// --- Lanes ------------------------------------------------------------------------------------------------

/** A cutter in a lane: running at least this fast, this far from the disc. */
const CUT_SPEED = 3.5;
const LANE_MIN_M = 6;
const LANE_MAX_M = 35;
/** A teammate this near the line from the disc to the cutter is in the lane... */
const LANE_HALF_M = 2.5;
/** ...when moving slower than this (a player running out of it is clearing). */
const STANDING_SPEED = 2.5;
/** Shorter than this is someone crossing. */
const CLOG_MIN_SEC = 0.6;

/** How far a place is off the line from a to b, and how far along it (0 to 1). */
export function offLine(a: Vec2, b: Vec2, p: Vec2): { off: number; along: number } {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return { off: dist(a, p), along: 0 };
  const along = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2;
  return { off: Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / Math.sqrt(len2), along };
}

export interface Clog {
  cutterId: number;
  /** The teammate standing in the lane. */
  blockerId: number;
  fromT: number;
  toT: number;
}

/** Teammates standing between the disc and a player cutting, with the times to look at. */
export function clogs(moments: readonly Moment[]): Clog[] {
  const open = new Map<string, Clog>();
  const out: Clog[] = [];
  for (const m of moments) {
    for (const c of m.offence) {
      const d = dist(c.at, m.disc);
      if (speed(c) < CUT_SPEED || d < LANE_MIN_M || d > LANE_MAX_M) continue;
      for (const b of m.offence) {
        if (b === c || speed(b) > STANDING_SPEED) continue;
        const { off, along } = offLine(m.disc, c.at, b.at);
        if (off > LANE_HALF_M || along < 0.15 || along > 0.9) continue;
        const key = `${c.trackId}:${b.trackId}`;
        const run = open.get(key);
        if (run && m.t - run.toT <= MOMENT_STEP_SEC * 2.5) run.toT = m.t;
        else {
          const next = { cutterId: c.trackId, blockerId: b.trackId, fromT: m.t, toT: m.t };
          open.set(key, next);
          out.push(next);
        }
      }
    }
  }
  return out.filter((c) => c.toT - c.fromT >= CLOG_MIN_SEC);
}

// --- Options ----------------------------------------------------------------------------------------------

export interface Option {
  trackId: number;
  at: Vec2;
  throwM: number;
  /** Metres gained toward the end zone. */
  gainM: number;
  /** Metres from the receiver to the nearest defender. */
  openM: number;
  /** Metres from the line of the throw to the nearest defender downfield of the mark; null with none near it. */
  laneM: number | null;
  /** 0 to 1: how open, not how likely to be caught. */
  open: number;
}

/**
 * Every receiver at a moment, the most open first. The score only combines how far the nearest defender is from
 * the receiver and from the throw's line, and how long the throw is: hand-set weights, not a completion rate.
 */
export function options(m: Moment): Option[] {
  return m.offence
    .map((o) => {
      const throwM = dist(o.at, m.disc);
      const openM = m.defence.length ? Math.min(...m.defence.map((d) => dist(d.at, o.at))) : Infinity;
      const inLane = m.defence
        .filter((d) => dist(d.at, m.disc) > 4)
        .map((d) => offLine(m.disc, o.at, d.at))
        .filter((l) => l.along > 0 && l.along < 0.95)
        .map((l) => l.off);
      const laneM = inLane.length ? Math.min(...inLane) : null;
      const score = 0.55 * Math.min(1, openM / 5) + 0.3 * Math.min(1, (laneM ?? 5) / 3) + 0.15 * Math.max(0, 1 - throwM / 45);
      return { trackId: o.trackId, at: o.at, throwM, gainM: o.at[0] - m.disc[0], openM, laneM, open: score };
    })
    .sort((a, b) => b.open - a.open);
}

// --- Similar moments --------------------------------------------------------------------------------------

/**
 * How unlike two moments are, metres a player: each side's players paired closest first, relative to the disc.
 * The same picture on the other side of the field counts as the same.
 */
export function unlike(a: Moment, b: Moment, width: number): number {
  const rel = (m: Moment, flip: boolean) => {
    const f = (s: Spot): Vec2 => [s.at[0] - m.disc[0], flip ? m.disc[1] - s.at[1] : s.at[1] - m.disc[1]];
    return { off: m.offence.map(f), def: m.defence.map(f), y: flip ? width - m.disc[1] : m.disc[1] };
  };
  const pair = (x: Vec2[], y: Vec2[]) => {
    const all = x.flatMap((p, i) => y.map((q, j) => ({ i, j, d: dist(p, q) }))).sort((p, q) => p.d - q.d);
    const [ui, uj] = [new Set<number>(), new Set<number>()];
    let sum = 0;
    for (const { i, j, d } of all) {
      if (ui.has(i) || uj.has(j)) continue;
      ui.add(i);
      uj.add(j);
      sum += d;
    }
    return { sum: sum + Math.abs(x.length - y.length) * 10, n: Math.max(x.length, y.length) };
  };
  const base = rel(a, false);
  return Math.min(
    ...[false, true].map((flip) => {
      const r = rel(b, flip);
      const [o, d] = [pair(base.off, r.off), pair(base.def, r.def)];
      return (o.sum + d.sum + Math.abs(base.y - r.y)) / Math.max(1, o.n + d.n);
    }),
  );
}
