/**
 * How much of a film the coach has named: per shot, the seconds of named player against the seconds of
 * tracked (not hidden) people, and per player, the seconds named and in how many shots. Drives the naming
 * progress panel and its "Next shot to name".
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

const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

/** Shots run from one cut to the next over the tracked span. */
export function namingProgress(
  tracks: readonly TrackEnds[],
  labels: readonly TrackLabel[],
  hidden: readonly number[],
  sceneCuts: readonly number[],
  span: readonly [number, number],
): NamingProgress {
  const edges = [span[0], ...sceneCuts.filter((c) => c > span[0] && c < span[1]), span[1]];
  const shots: ShotProgress[] = edges.slice(0, -1).map((start, k) => ({ start, end: edges[k + 1]!, namedSec: 0, trackedSec: 0 }));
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

/** The shot with the most tracked time still unnamed (index), or null when every shot is mostly named. */
export function nextShotToName(shots: readonly ShotProgress[], doneShare = 0.8): number | null {
  let best: number | null = null;
  let most = 0;
  shots.forEach((s, k) => {
    if (s.end - s.start < MIN_SHOT_SEC || s.trackedSec <= 0) return;
    if (s.namedSec >= doneShare * s.trackedSec) return;
    const left = s.trackedSec - s.namedSec;
    if (left > most) {
      most = left;
      best = k;
    }
  });
  return best;
}
