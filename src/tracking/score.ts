/**
 * How well tracking kept players' identities, scored against the coach's names (`TrackLabel`): once the
 * coach has named the players in a stretch of film, those names are the ground truth for who is who, and
 * every place the coach had to step in is a tracking mistake.
 *
 * - Breaks: a player's name had to be put on another track (the tracker lost them and started a new ID).
 * - Swaps: one track carries two players' names (the tracker's box moved from one player to another).
 * - Coverage: of the time between a player's first and last named moment, the share with a named box.
 *
 * Only named stretches count. It says nothing about players the coach never named, and a coach who names
 * only easy stretches will see a flattering score.
 */

import type { TrackEnds, TrackLabel } from "./labels";

export interface PlayerScore {
  playerId: string;
  tracks: number;
  breaks: number;
  namedSec: number;
  spanSec: number;
  coverage: number;
}

export interface TrackingScore {
  players: PlayerScore[];
  /** Tracks carrying more than one player's name. */
  swaps: { trackId: number; playerIds: string[] }[];
  /** Breaks per player per minute of named span, over all named players. */
  breaksPerPlayerMinute: number | null;
  /** Named time over named span, over all named players. */
  coverage: number | null;
}

/** Total length of the union of [start, end] ranges. */
function unionSec(ranges: [number, number][]): number {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  let total = 0;
  let cur: [number, number] | null = null;
  for (const [s, e] of sorted) {
    if (!cur || s > cur[1]) {
      if (cur) total += cur[1] - cur[0];
      cur = [s, e];
    } else cur[1] = Math.max(cur[1], e);
  }
  if (cur) total += cur[1] - cur[0];
  return total;
}

export function scoreTracking(labels: TrackLabel[], ends: TrackEnds[] = [], hidden: ReadonlySet<number> = new Set()): TrackingScore {
  const byTrack = new Map(ends.map((e) => [e.trackId, e]));
  const visible = labels.filter((l) => !hidden.has(l.trackId));
  const byPlayer = new Map<string, TrackLabel[]>();
  for (const l of visible) byPlayer.set(l.playerId, [...(byPlayer.get(l.playerId) ?? []), l]);

  const players: PlayerScore[] = [...byPlayer.entries()].map(([playerId, ls]) => {
    // A label's range is clipped to its track's life when the ends are known.
    const ranges = ls.map((l): [number, number] => {
      const e = byTrack.get(l.trackId);
      return e ? [Math.max(l.startT, e.firstT), Math.min(l.endT, e.lastT)] : [l.startT, l.endT];
    });
    const valid = ranges.filter(([s, e]) => e >= s);
    const span = valid.length ? Math.max(...valid.map((r) => r[1])) - Math.min(...valid.map((r) => r[0])) : 0;
    const named = unionSec(valid);
    const tracks = new Set(ls.map((l) => l.trackId)).size;
    return { playerId, tracks, breaks: Math.max(0, tracks - 1), namedSec: named, spanSec: span, coverage: span > 0 ? named / span : 1 };
  });

  const playersOf = new Map<number, Set<string>>();
  for (const l of visible) playersOf.set(l.trackId, (playersOf.get(l.trackId) ?? new Set()).add(l.playerId));
  const swaps = [...playersOf.entries()]
    .filter(([, ids]) => ids.size > 1)
    .map(([trackId, ids]) => ({ trackId, playerIds: [...ids].sort() }))
    .sort((a, b) => a.trackId - b.trackId);

  const spanMin = players.reduce((s, p) => s + p.spanSec, 0) / 60;
  const named = players.reduce((s, p) => s + p.namedSec, 0);
  const span = players.reduce((s, p) => s + p.spanSec, 0);
  return {
    players: players.sort((a, b) => b.breaks - a.breaks || a.playerId.localeCompare(b.playerId)),
    swaps,
    breaksPerPlayerMinute: spanMin > 0 ? players.reduce((s, p) => s + p.breaks, 0) / spanMin : null,
    coverage: span > 0 ? named / span : null,
  };
}
