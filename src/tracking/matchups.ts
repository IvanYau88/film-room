/**
 * Who was on whom: at each field sample (`field-metrics.ts`, SAMPLE_HZ), every named player's nearest player
 * of the other team, when that player is close enough to be guarding or being guarded and is named too. Summed
 * over a window, the opponent a player spent the most time beside is their matchup for that point.
 *
 * Rests on the team colours and the field mapping, like the other field numbers: an estimate for the coach to
 * check, never a fact on a player's page.
 */
import type { FieldSample } from "./field-metrics";
import { SAMPLE_HZ } from "./field-metrics";
import type { TrackLabel } from "./labels";

/** Farther than this from every opponent, a player is not in a matchup at that moment (open, or across the field). */
export const MATCHUP_MAX_M = 5;

export interface Matchup {
  playerId: string;
  opponentId: string;
  /** Seconds the opponent was the player's nearest, within MATCHUP_MAX_M. */
  sec: number;
}

/** A lookup of the player each track is named as at a time (file time). */
export function namer(labels: readonly TrackLabel[]): (trackId: number, t: number) => string | null {
  const byTrack = new Map<number, TrackLabel[]>();
  for (const l of labels) byTrack.set(l.trackId, [...(byTrack.get(l.trackId) ?? []), l]);
  return (trackId, t) => byTrack.get(trackId)?.find((l) => l.startT <= t && t <= l.endT)?.playerId ?? null;
}

/** The nearest player on another team than `p` among `others`, and how far away, in field metres. */
export function nearestOpponent<T extends { team: string | null; at: readonly [number, number] }>(
  p: T,
  others: readonly T[],
): { player: T | null; distance: number } {
  let player: T | null = null;
  let distance = Infinity;
  for (const q of others) {
    if (q.team === p.team) continue;
    const d = Math.hypot(p.at[0] - q.at[0], p.at[1] - q.at[1]);
    if (d < distance) {
      distance = d;
      player = q;
    }
  }
  return { player, distance };
}

/** Seconds each named player spent beside each named opponent over the samples, most first. */
export function matchups(
  samples: readonly FieldSample[],
  nameAt: (trackId: number, t: number) => string | null,
  maxM = MATCHUP_MAX_M,
): Matchup[] {
  const sec = new Map<string, Matchup>();
  for (const s of samples) {
    const known = s.positions
      .filter((p) => p.team !== null)
      .map((p) => ({ ...p, playerId: nameAt(p.trackId, s.t) }));
    for (const p of known) {
      if (!p.playerId) continue;
      const { player: best, distance: bestD } = nearestOpponent(p, known);
      // The nearest opponent, named or not: an unnamed one still means this player was not on anyone named.
      if (!best || bestD > maxM || !best.playerId || best.playerId === p.playerId) continue;
      const key = `${p.playerId}\u0000${best.playerId}`;
      const m = sec.get(key) ?? { playerId: p.playerId, opponentId: best.playerId, sec: 0 };
      m.sec += 1 / SAMPLE_HZ;
      sec.set(key, m);
    }
  }
  return [...sec.values()].sort((a, b) => b.sec - a.sec || a.playerId.localeCompare(b.playerId));
}

/** Adds up matchups from several windows (the parts of a shot, or several shots). */
export function addMatchups(lists: readonly (readonly Matchup[])[]): Matchup[] {
  const sec = new Map<string, Matchup>();
  for (const list of lists) {
    for (const m of list) {
      const key = `${m.playerId}\u0000${m.opponentId}`;
      const t = sec.get(key) ?? { ...m, sec: 0 };
      t.sec += m.sec;
      sec.set(key, t);
    }
  }
  return [...sec.values()].sort((a, b) => b.sec - a.sec || a.playerId.localeCompare(b.playerId));
}
