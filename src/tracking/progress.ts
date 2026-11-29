/**
 * How much of a film the coach has named: per shot, the seconds of named player against the seconds of
 * tracked (not hidden) people, and per player, the seconds named and in how many shots. Drives the naming
 * progress panel and its "Next to name", which pauses where a shot has the most people still unnamed, or,
 * given each unnamed track's reach (`reach.ts`), where naming the people on screen would name the most film.
 */
import type { TrackEnds, TrackLabel } from "./labels";

export interface ShotProgress {
  /** File time. */
  start: number;
  end: number;
  /** Seconds of track named, summed over tracks. */
  namedSec: number;
  /** Seconds of visible track, summed over tracks: what could be named. */
  trackedSec: number;
  /**
   * The moment in the shot with the most visible people still unnamed (file time), or with the most reach when
   * it was given, and how many are unnamed there; null when none.
   */
  busiest: { t: number; unnamed: number } | null;
}

export interface PlayerProgress {
  playerId: string;
  namedSec: number;
  shots: number;
}

export interface NamingProgress {
  shots: ShotProgress[];
  players: PlayerProgress[];
  namedSec: number;
  trackedSec: number;
}

/** Skip this much after a cut: the drone settles and tracks start. */
export const INTO_SHOT_SEC = 3;

/** Parts of [from, to] not covered by any of the ranges. */
function uncovered(from: number, to: number, ranges: readonly (readonly [number, number])[]): [number, number][] {
  const out: [number, number][] = [];
  let at = from;
  for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0])) {
    if (b <= at) continue;
    if (a >= to) break;
    if (a > at) out.push([at, a]);
    at = Math.max(at, b);
  }
  if (at < to) out.push([at, to]);
  return out;
}

/** An unnamed stretch of a track, [from, to], and what naming it is worth (1 a person, or its reach). */
export type Gap = readonly [number, number, number?];

/**
 * The time in [start, end] where the unnamed stretches on screen are worth the most (by default, the most of
 * them). Ties go to the earliest; the time is a little into that stretch so a paused frame shows its boxes.
 */
export function busiestMoment(gaps: readonly Gap[], start: number, end: number): { t: number; unnamed: number } | null {
  const events: [number, number, number][] = [];
  for (const [a, b, w = 1] of gaps) {
    const from = Math.max(a, start);
    const to = Math.min(b, end);
    if (to <= from) continue;
    events.push([from, 1, w], [to, -1, -w]);
  }
  // Ends before starts at the same time, so touching stretches do not count as overlapping.
  events.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  let count = 0;
  let worth = 0;
  let bestWorth = -Infinity;
  let best: { t: number; unnamed: number } | null = null;
  events.forEach(([t, d, w], k) => {
    count += d;
    worth += w;
    const next = events[k + 1]?.[0] ?? t;
    if (d > 0 && next > t && worth > bestWorth + 1e-9) {
      bestWorth = worth;
      best = { t: t + Math.min(1, (next - t) / 2), unnamed: count };
    }
  });
  return best;
}

const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

/** Shots run from one cut to the next over the tracked span. */
export function namingProgress(
  tracks: readonly TrackEnds[],
  labels: readonly TrackLabel[],
  hidden: readonly number[],
  sceneCuts: readonly number[],
  span: readonly [number, number],
  /** Seconds a name on each wholly unnamed track would cover (`chainReach`); without it, every person counts 1. */
  reach?: ReadonlyMap<number, number>,
): NamingProgress {
  const edges = [span[0], ...sceneCuts.filter((c) => c > span[0] && c < span[1]), span[1]];
  const shots: ShotProgress[] = edges.slice(0, -1).map((start, k) => ({
    start,
    end: edges[k + 1]!,
    namedSec: 0,
    trackedSec: 0,
    busiest: null as ShotProgress["busiest"],
  }));
  const hide = new Set(hidden);
  const byId = new Map(tracks.map((t) => [t.trackId, t]));
  for (const t of tracks) {
    if (hide.has(t.trackId)) continue;
    for (const s of shots) s.trackedSec += overlap(t.firstT, t.lastT, s.start, s.end);
  }
  const players = new Map<string, { namedSec: number; shots: Set<number> }>();
  for (const l of labels) {
    const t = byId.get(l.trackId);
    if (!t || hide.has(l.trackId)) continue;
    // A label may run past its track's ends (a whole-track name stored with round times).
    const from = Math.max(l.startT, t.firstT);
    const to = Math.min(l.endT, t.lastT);
    if (to <= from) continue;
    const p = players.get(l.playerId) ?? { namedSec: 0, shots: new Set<number>() };
    shots.forEach((s, k) => {
      const sec = overlap(from, to, s.start, s.end);
      if (sec <= 0) return;
      s.namedSec += sec;
      p.namedSec += sec;
      p.shots.add(k);
    });
    players.set(l.playerId, p);
  }
  const named = new Map<number, [number, number][]>();
  for (const l of labels) named.set(l.trackId, [...(named.get(l.trackId) ?? []), [l.startT, l.endT]]);
  const gaps: Gap[] = tracks
    .filter((t) => !hide.has(t.trackId))
    .flatMap((t) =>
      uncovered(t.firstT, t.lastT, named.get(t.trackId) ?? []).map(([a, b]): Gap => {
        if (!reach) return [a, b];
        const whole = !named.has(t.trackId);
        return [a, b, whole ? (reach.get(t.trackId) ?? b - a) : b - a];
      }),
    );
  for (const s of shots) s.busiest = busiestMoment(gaps, Math.min(s.start + INTO_SHOT_SEC, s.end), s.end);
  return {
    shots,
    players: [...players]
      .map(([playerId, p]) => ({ playerId, namedSec: p.namedSec, shots: p.shots.size }))
      .sort((a, b) => b.namedSec - a.namedSec),
    namedSec: shots.reduce((s, x) => s + x.namedSec, 0),
    trackedSec: shots.reduce((s, x) => s + x.trackedSec, 0),
  };
}

/** Shots shorter than this are usually a drone turning between points: not worth naming. */
export const MIN_SHOT_SEC = 15;

/**
 * The shot with the most tracked time still unnamed (index), or null when every shot is mostly named. `include`
 * limits it to some shots (a practice section).
 */
export function nextShotToName(
  shots: readonly ShotProgress[],
  doneShare = 0.8,
  include: (s: ShotProgress) => boolean = () => true,
): number | null {
  let best: number | null = null;
  let most = 0;
  shots.forEach((s, k) => {
    if (s.end - s.start < MIN_SHOT_SEC || s.trackedSec <= 0 || !include(s)) return;
    if (s.namedSec >= doneShare * s.trackedSec) return;
    const left = s.trackedSec - s.namedSec;
    if (left > most) {
      most = left;
      best = k;
    }
  });
  return best;
}
