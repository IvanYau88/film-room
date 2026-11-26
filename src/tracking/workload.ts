import type { PlayerMetrics } from "./field-metrics";

/**
 * Workload by shot: the film's drone shots (the stretches between scene cuts, which in practice film are
 * usually points, with drills and breaks in between for the coach to leave out) and each named player's
 * distance, top speed and fast runs in each. Pure: the panel fetches each shot's field numbers through the
 * metrics route and adds them up here.
 */

/** Shots shorter than this are a few seconds of re-framing between points, not a point. */
export const MIN_SHOT_SEC = 15;
/** The metrics route reads at most this much film per request; a longer shot is read in parts. */
export const MAX_PART_SEC = 300;

export interface Shot {
  /** 1-based, in film order. */
  n: number;
  /** YouTube time. */
  start: number;
  end: number;
}

/**
 * The shots between scene cuts (file time) within the tracked span (file time), on the YouTube clock, leaving
 * out short ones.
 */
export function shotsOf(
  sceneCuts: readonly number[],
  span: readonly [number, number],
  offsetSec: number,
  minSec = MIN_SHOT_SEC,
): Shot[] {
  const [from, to] = span;
  const edges = [from, ...[...sceneCuts].filter((c) => c > from && c < to).sort((a, b) => a - b), to];
  const shots: Shot[] = [];
  for (let k = 1; k < edges.length; k++) {
    if (edges[k]! - edges[k - 1]! < minSec) continue;
    shots.push({ n: shots.length + 1, start: edges[k - 1]! + offsetSec, end: edges[k]! + offsetSec });
  }
  return shots;
}

/** A shot split into parts the metrics route accepts. */
export function partsOf(shot: Shot, maxSec = MAX_PART_SEC): { start: number; end: number }[] {
  const parts: { start: number; end: number }[] = [];
  for (let s = shot.start; s < shot.end; s += maxSec) parts.push({ start: s, end: Math.min(shot.end, s + maxSec) });
  return parts;
}

/** What the metrics route returns per track, with the player it is named as over the window. */
export type NamedMetrics = PlayerMetrics & { playerId: string | null };

export interface ShotWork {
  distanceM: number;
  topSpeedMs: number | null;
  fastRuns: number;
  /** Seconds the player was on the mapped field in the shot. */
  mappedSec: number;
}

export interface ShotResult {
  shot: Shot;
  /** Share of the shot's frames with a field mapping; 0 means the shot has no anchor yet. */
  mappedShare: number;
  /** Per named player. Unnamed tracks are left out: their numbers belong to nobody yet. */
  players: Map<string, ShotWork>;
}

/** One shot's numbers per named player, from the metrics of its parts (a player's tracks add up). */
export function shotResult(shot: Shot, parts: { mappedShare: number; seconds: number; players: NamedMetrics[] }[]): ShotResult {
  const players = new Map<string, ShotWork>();
  let mapped = 0;
  let seconds = 0;
  for (const part of parts) {
    mapped += part.mappedShare * part.seconds;
    seconds += part.seconds;
    for (const p of part.players) {
      if (!p.playerId) continue;
      const w = players.get(p.playerId) ?? { distanceM: 0, topSpeedMs: null, fastRuns: 0, mappedSec: 0 };
      w.distanceM += p.distanceM;
      w.fastRuns += p.fastRuns;
      w.mappedSec += p.mappedSec;
      if (p.topSpeedMs !== null && (w.topSpeedMs === null || p.topSpeedMs > w.topSpeedMs)) w.topSpeedMs = p.topSpeedMs;
      players.set(p.playerId, w);
    }
  }
  return { shot, mappedShare: seconds ? mapped / seconds : 0, players };
}

/**
 * A player played a shot when they were on the mapped field for at least this many seconds of it (or a third
 * of it, for short shots): a sideline player crossing the frame for a moment did not play the point.
 */
const PLAYED_SEC = 10;

export function played(work: ShotWork, shot: Shot): boolean {
  return work.mappedSec >= Math.min(PLAYED_SEC, (shot.end - shot.start) / 3);
}

export interface PlayerWorkload {
  playerId: string;
  /** Shots (points) played among those counted. */
  points: number;
  distanceM: number;
  /** Mean distance per point played. */
  perPointM: number;
  topSpeedMs: number | null;
  fastRuns: number;
}

/** Totals per named player over the shots the coach counts as points, most points then most distance first. */
export function workload(results: readonly ShotResult[], counted: ReadonlySet<number>): PlayerWorkload[] {
  const totals = new Map<string, PlayerWorkload>();
  for (const r of results) {
    if (!counted.has(r.shot.n)) continue;
    for (const [playerId, w] of r.players) {
      if (!played(w, r.shot)) continue;
      const t = totals.get(playerId) ?? { playerId, points: 0, distanceM: 0, perPointM: 0, topSpeedMs: null, fastRuns: 0 };
      t.points += 1;
      t.distanceM += w.distanceM;
      t.fastRuns += w.fastRuns;
      if (w.topSpeedMs !== null && (t.topSpeedMs === null || w.topSpeedMs > t.topSpeedMs)) t.topSpeedMs = w.topSpeedMs;
      totals.set(playerId, t);
    }
  }
  return [...totals.values()]
    .map((t) => ({ ...t, perPointM: t.distanceM / t.points }))
    .sort((a, b) => b.points - a.points || b.distanceM - a.distanceM);
}

export interface LineRow {
  playerId: string;
  /** Distance in each counted shot, in shot order; null where the player did not play it. */
  cells: (number | null)[];
  points: number;
}

/**
 * Who played which point: one row per named player, one cell per counted shot (its distance, or null), the
 * players with the most points first. For spotting who is playing too much or too little.
 */
export function lineGrid(results: readonly ShotResult[], counted: ReadonlySet<number>): { shots: Shot[]; rows: LineRow[] } {
  const used = results.filter((r) => counted.has(r.shot.n));
  const ids = new Set(used.flatMap((r) => [...r.players].filter(([, w]) => played(w, r.shot)).map(([id]) => id)));
  const rows = [...ids].map((playerId) => {
    const cells = used.map((r) => {
      const w = r.players.get(playerId);
      return w && played(w, r.shot) ? w.distanceM : null;
    });
    return { playerId, cells, points: cells.filter((c) => c !== null).length };
  });
  rows.sort((a, b) => b.points - a.points || a.playerId.localeCompare(b.playerId));
  return { shots: used.map((r) => r.shot), rows };
}
