import type { ThrowOnField } from "./field-map";
import type { PlayerMetrics, Team, TeamMetrics } from "./field-metrics";
import { addMatchups, type Matchup } from "./matchups";
import type { Throw } from "./throws";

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
  /** Who was on whom in the shot (`matchups.ts`). */
  matchups: Matchup[];
  /** Cuts per named player in the shot. */
  cuts: Map<string, number>;
  /** Of those, how many had a timing grade and how many were on time (`cut-timing.ts`). */
  cutTiming: Map<string, { graded: number; onTime: number }>;
  /** Each disc flight in the shot on the field, by flight id (`throwsOnField`). */
  fieldThrows: Map<number, ThrowOnField>;
  /** Per team: spacing, space control and open space, averaged over the shot's mapped time. */
  teams: Record<Team, TeamMetrics>;
}

/** What the metrics route returns for one part of a shot. */
export interface ShotPart {
  mappedShare: number;
  seconds: number;
  players: NamedMetrics[];
  matchups?: Matchup[];
  cuts?: { playerId: string; n: number; graded?: number; onTime?: number }[];
  fieldThrows?: ThrowOnField[];
  teams?: Record<Team, TeamMetrics>;
}

/** Mean of the parts' values, weighted by their mapped seconds, skipping parts without one. */
function weighted(parts: readonly ShotPart[], pick: (p: ShotPart) => number | null | undefined): number | null {
  let sum = 0;
  let weight = 0;
  for (const p of parts) {
    const v = pick(p);
    const w = p.mappedShare * p.seconds;
    if (v === null || v === undefined || w <= 0) continue;
    sum += v * w;
    weight += w;
  }
  return weight > 0 ? sum / weight : null;
}

/** One shot's numbers per named player, from the metrics of its parts (a player's tracks add up). */
export function shotResult(shot: Shot, parts: ShotPart[]): ShotResult {
  const players = new Map<string, ShotWork>();
  const cuts = new Map<string, number>();
  const cutTiming = new Map<string, { graded: number; onTime: number }>();
  const fieldThrows = new Map<number, ThrowOnField>();
  let mapped = 0;
  let seconds = 0;
  for (const part of parts) {
    mapped += part.mappedShare * part.seconds;
    seconds += part.seconds;
    for (const c of part.cuts ?? []) {
      cuts.set(c.playerId, (cuts.get(c.playerId) ?? 0) + c.n);
      const t = cutTiming.get(c.playerId) ?? { graded: 0, onTime: 0 };
      t.graded += c.graded ?? 0;
      t.onTime += c.onTime ?? 0;
      cutTiming.set(c.playerId, t);
    }
    for (const t of part.fieldThrows ?? []) if (!fieldThrows.has(t.flightId)) fieldThrows.set(t.flightId, t);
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
  const team = (t: Team): TeamMetrics => ({
    spacingM2: weighted(parts, (p) => p.teams?.[t].spacingM2),
    controlShare: weighted(parts, (p) => p.teams?.[t].controlShare),
    openSpaceM: weighted(parts, (p) => p.teams?.[t].openSpaceM),
  });
  return {
    shot,
    mappedShare: seconds ? mapped / seconds : 0,
    players,
    matchups: addMatchups(parts.map((p) => p.matchups ?? [])),
    cuts,
    cutTiming,
    fieldThrows,
    teams: { A: team("A"), B: team("B") },
  };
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
  /** Cuts in the counted shots (`cuts.ts`). */
  cuts: number;
  /** Of those, the ones with a timing grade, and the ones on time (`cut-timing.ts`). */
  cutsGraded: number;
  cutsOnTime: number;
}

/** Totals per named player over the shots the coach counts as points, most points then most distance first. */
export function workload(results: readonly ShotResult[], counted: ReadonlySet<number>): PlayerWorkload[] {
  const totals = new Map<string, PlayerWorkload>();
  for (const r of results) {
    if (!counted.has(r.shot.n)) continue;
    for (const [playerId, w] of r.players) {
      if (!played(w, r.shot)) continue;
      const t = totals.get(playerId) ?? { playerId, points: 0, distanceM: 0, perPointM: 0, topSpeedMs: null, fastRuns: 0, cuts: 0, cutsGraded: 0, cutsOnTime: 0 };
      t.points += 1;
      t.cuts += r.cuts.get(playerId) ?? 0;
      t.cutsGraded += r.cutTiming?.get(playerId)?.graded ?? 0;
      t.cutsOnTime += r.cutTiming?.get(playerId)?.onTime ?? 0;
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

/** A player's matchups over the counted shots, most time first, keeping those of at least MIN_MATCHUP_SEC. */
export const MIN_MATCHUP_SEC = 5;

export function matchupsOver(results: readonly ShotResult[], counted: ReadonlySet<number>): Map<string, Matchup[]> {
  const all = addMatchups(results.filter((r) => counted.has(r.shot.n)).map((r) => r.matchups));
  const out = new Map<string, Matchup[]>();
  for (const m of all) {
    if (m.sec < MIN_MATCHUP_SEC) continue;
    out.set(m.playerId, [...(out.get(m.playerId) ?? []), m]);
  }
  return out;
}

export interface ThrowStats {
  playerId: string;
  /** Throws they made. */
  thrown: number;
  /** Of those, caught by a named player (the coach's pick, or the tracker's guess, which is often a defender). */
  completed: number;
  /** Of those, the coach marked incomplete. */
  incomplete: number;
  /** Throws they caught. */
  caught: number;
  /** Mean and longest field length of their completed throws that were on the field map, metres. */
  meanCompletedM: number | null;
  longestCompletedM: number | null;
}

/** Every throw on the field over the results, by flight id. */
export function fieldThrowsOver(results: readonly ShotResult[]): Map<number, ThrowOnField> {
  const out = new Map<number, ThrowOnField>();
  for (const r of results) for (const [id, t] of r.fieldThrows) if (!out.has(id)) out.set(id, t);
  return out;
}

/** Every measured throw length over the results, by flight id. */
export function lengthsOver(results: readonly ShotResult[]): Map<number, number> {
  return new Map([...fieldThrowsOver(results)].map(([id, t]) => [id, t.m]));
}

/**
 * Throws and catches per named player, over throws released in the counted shots. Receivers the coach did not
 * set are the tracker's guess, so `completed` and `caught` lean on the coach having checked them.
 */
export function throwStats(
  throws: readonly Throw[],
  shots: readonly Shot[],
  counted: ReadonlySet<number>,
  lengths: ReadonlyMap<number, number> = new Map(),
): Map<string, ThrowStats> {
  const inCounted = (t: number) => shots.some((s) => counted.has(s.n) && s.start <= t && t < s.end);
  const out = new Map<string, ThrowStats>();
  const row = (playerId: string): ThrowStats =>
    out.get(playerId) ?? { playerId, thrown: 0, completed: 0, incomplete: 0, caught: 0, meanCompletedM: null, longestCompletedM: null };
  const measured = new Map<string, number[]>();
  for (const t of throws) {
    if (!inCounted(t.releaseSec ?? t.startSec)) continue;
    const thrower = t.thrower.playerId;
    const receiver = t.incomplete ? null : t.receiver.playerId;
    if (thrower) {
      const r = row(thrower);
      r.thrown += 1;
      if (t.incomplete) r.incomplete += 1;
      else if (receiver && receiver !== thrower) {
        r.completed += 1;
        const m = lengths.get(t.flightId);
        if (m !== undefined) measured.set(thrower, [...(measured.get(thrower) ?? []), m]);
      }
      out.set(thrower, r);
    }
    if (receiver && receiver !== thrower) {
      const r = row(receiver);
      r.caught += 1;
      out.set(receiver, r);
    }
  }
  for (const [playerId, ms] of measured) {
    const r = out.get(playerId)!;
    r.meanCompletedM = ms.reduce((s, m) => s + m, 0) / ms.length;
    r.longestCompletedM = Math.max(...ms);
  }
  return out;
}

export interface ShotTeams {
  shot: Shot;
  teams: Record<Team, TeamMetrics>;
}

/** Each counted, mapped shot's team numbers, in film order. */
export function teamsByShot(results: readonly ShotResult[], counted: ReadonlySet<number>): ShotTeams[] {
  return results
    .filter((r) => counted.has(r.shot.n) && r.mappedShare >= 0.5)
    .map((r) => ({ shot: r.shot, teams: r.teams }));
}
