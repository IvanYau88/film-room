/**
 * Tactics measures tried on the BBQ v Dreadnought film and not in the app (README "Tactics"): they run, but nothing
 * has shown yet that they are right. Scored by `tactics-survey.ts`.
 */
import type { Vec2 } from "../../src/tracking/field";
import { dist, DOWNFIELD_M, MOMENT_STEP_SEC, type Moment, type Spot } from "../../src/tracking/tactics";

// --- Cuts -------------------------------------------------------------------------------------------------

export type CutShape = "under" | "deep" | "up-line" | "across" | "clear";

/**
 * What kind of cut it was, from where it started and ended relative to the disc. "clear": it left the side of
 * the field the disc could be thrown to and nobody could have been meant to throw it.
 */
export function cutShape(disc: Vec2, from: Vec2, to: Vec2, width: number): CutShape {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const closer = dist(from, disc) - dist(to, disc);
  const nearSide = (y: number) => Math.min(y, width - y);
  if (from[0] - disc[0] < DOWNFIELD_M && dx >= 4 && nearSide(to[1]) < width / 3 && nearSide(disc[1]) < width / 2) return "up-line";
  if (dx <= -3 && closer >= 2) return "under";
  if (dx >= 3 && dx >= Math.abs(dy) * 0.8) return "deep";
  if (closer < -2) return "clear";
  return "across";
}

/** Metres to the nearest teammate other than the holder: how much room a cutter started with. */
export function room(m: Moment, trackId: number): number | null {
  const me = m.offence.find((s) => s.trackId === trackId);
  const others = m.offence.filter((s) => s.trackId !== trackId);
  return me && others.length ? Math.min(...others.map((s) => dist(s.at, me.at))) : null;
}

// --- Defence ----------------------------------------------------------------------------------------------

/** Farther than this a defender is not on anyone. */
const GUARD_MAX_M = 12;

/** Who guards whom at a moment: the closest pairs first, each player once. */
export function guards(m: Moment): Map<number, { defender: Spot; m: number }> {
  const pairs = [...m.offence, ...(m.holder ? [m.holder] : [])].flatMap((o) => m.defence.map((d) => ({ o, d, m: dist(o.at, d.at) })));
  const out = new Map<number, { defender: Spot; m: number }>();
  const used = new Set<number>();
  for (const p of pairs.sort((a, b) => a.m - b.m)) {
    if (p.m > GUARD_MAX_M || out.has(p.o.trackId) || used.has(p.d.trackId)) continue;
    out.set(p.o.trackId, { defender: p.d, m: p.m });
    used.add(p.d.trackId);
  }
  return out;
}

/** The side the mark leaves open, as the sign of y away from the mark; null with no mark or one straight on. */
export function forceSide(m: Moment): 1 | -1 | null {
  if (!m.holder) return null;
  const mark = m.defence.filter((d) => dist(d.at, m.disc) <= 5).sort((a, b) => dist(a.at, m.disc) - dist(b.at, m.disc))[0];
  if (!mark) return null;
  const dy = mark.at[1] - m.holder.at[1];
  return Math.abs(dy) < 0.6 ? null : dy > 0 ? -1 : 1;
}

export interface Guarding {
  offenceId: number;
  defenderId: number;
  cushionM: number;
  /** "under": the defender is nearer the disc's end; "deep": farther from it. */
  depth: "under" | "deep" | "even";
  /** On the side the mark leaves open, where the throw comes. */
  forceSide: boolean | null;
}

/** How each downfield defender is standing on their player at a moment. */
export function guarding(m: Moment): Guarding[] {
  const side = forceSide(m);
  const out: Guarding[] = [];
  for (const [offenceId, g] of guards(m)) {
    const o = m.offence.find((s) => s.trackId === offenceId);
    if (!o || o.at[0] - m.disc[0] < DOWNFIELD_M) continue;
    const dx = g.defender.at[0] - o.at[0];
    const dy = g.defender.at[1] - o.at[1];
    out.push({
      offenceId,
      defenderId: g.defender.trackId,
      cushionM: g.m,
      depth: dx < -1 ? "under" : dx > 1 ? "deep" : "even",
      forceSide: side === null || Math.abs(dy) < 0.5 ? null : Math.sign(dy) === side,
    });
  }
  return out;
}

export type DefenceShape = "person" | "cup" | "umbrella";

/** A cup: at least this many within this distance of the disc. */
const CUP_MIN = 3;
const CUP_M = 5.5;
/** An umbrella: at least this many in a wall a little farther off, strung across. */
const WALL_FROM_M = 3;
const WALL_TO_M = 10;
const WALL_WIDTH_M = 9;

/**
 * Person or zone at a moment. A crowd round the disc is only a zone when those defenders have nobody of their
 * own there: handlers bring their defenders with them.
 */
export function defenceShapeAt(m: Moment): DefenceShape | null {
  if (m.defence.length < 5) return null;
  const extra = (reach: number) => m.offence.filter((s) => dist(s.at, m.disc) <= reach).length + 1;
  const cup = m.defence.filter((d) => dist(d.at, m.disc) <= CUP_M);
  if (cup.length >= CUP_MIN && cup.length - extra(CUP_M + 1) >= 1) return "cup";
  const wall = m.defence.filter((d) => d.at[0] > m.disc[0] && dist(d.at, m.disc) >= WALL_FROM_M && dist(d.at, m.disc) <= WALL_TO_M);
  if (wall.length >= CUP_MIN && wall.length - (extra(WALL_TO_M) - 1) >= 2) {
    const ys = wall.map((d) => d.at[1]);
    if (Math.max(...ys) - Math.min(...ys) >= WALL_WIDTH_M) return "umbrella";
  }
  return "person";
}

export interface Poach {
  /** The player left alone. */
  offenceId: number;
  fromT: number;
  toT: number;
  /** Metres to anyone on defence, on average. */
  openM: number;
}

/** Left alone: nobody on defence within this far, and near enough to throw to. */
const ALONE_M = 6;
const THROWABLE_M = 30;
const ALONE_MIN_SEC = 1;

/** Offence players nobody is near, long enough to be thrown to. */
export function leftAlone(moments: readonly Moment[]): Poach[] {
  const open = new Map<number, Poach & { n: number }>();
  const out: (Poach & { n: number })[] = [];
  for (const m of moments) {
    if (m.defence.length < 6) continue;
    for (const o of m.offence) {
      const near = Math.min(...m.defence.map((d) => dist(d.at, o.at)));
      if (near < ALONE_M || dist(o.at, m.disc) > THROWABLE_M) continue;
      const run = open.get(o.trackId);
      if (run && m.t - run.toT <= MOMENT_STEP_SEC * 1.5) {
        run.openM = (run.openM * run.n + near) / (run.n + 1);
        run.n++;
        run.toT = m.t;
      } else {
        const next = { offenceId: o.trackId, fromT: m.t, toT: m.t, openM: near, n: 1 };
        open.set(o.trackId, next);
        out.push(next);
      }
    }
  }
  return out.filter((p) => p.toT - p.fromT >= ALONE_MIN_SEC).map(({ offenceId, fromT, toT, openM }) => ({ offenceId, fromT, toT, openM }));
}
