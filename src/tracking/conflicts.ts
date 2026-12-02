import type { TrackLabel } from "./labels";

/**
 * One player named on two boxes at the same moment: always a mistake, almost always a track that jumped to
 * someone else at a crossing and took its whole-track name along. File time.
 */
export interface NameConflict {
  playerId: string;
  /** The track already named when the other one began: usually the one that jumped. */
  older: number;
  newer: number;
  /** When both carry the name. */
  startT: number;
  endT: number;
}

/** Shorter overlaps are a hand-off between two tracks of one player, not a conflict. */
export const MIN_CONFLICT_SEC = 0.5;

/**
 * Every place a player is named on two visible tracks at once, earliest first. Overlapping stretches of the
 * same two tracks are reported once, over their whole span.
 */
export function nameConflicts(labels: readonly TrackLabel[], hidden: ReadonlySet<number> = new Set()): NameConflict[] {
  const byPlayer = new Map<string, TrackLabel[]>();
  for (const l of labels) {
    if (hidden.has(l.trackId)) continue;
    const list = byPlayer.get(l.playerId) ?? [];
    list.push(l);
    byPlayer.set(l.playerId, list);
  }
  const found = new Map<string, NameConflict>();
  for (const [playerId, list] of byPlayer) {
    list.sort((a, b) => a.startT - b.startT || a.trackId - b.trackId);
    // When each track first carries the name: the one named first is the one that was already going.
    const first = new Map<number, number>();
    for (const l of list) if (!first.has(l.trackId)) first.set(l.trackId, l.startT);
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i]!;
        const b = list[j]!;
        if (b.startT >= a.endT) break;
        if (a.trackId === b.trackId) continue;
        const startT = Math.max(a.startT, b.startT);
        const endT = Math.min(a.endT, b.endT);
        if (endT - startT < MIN_CONFLICT_SEC) continue;
        const fa = first.get(a.trackId)!;
        const fb = first.get(b.trackId)!;
        const [older, newer] = fa < fb || (fa === fb && a.trackId < b.trackId) ? [a, b] : [b, a];
        const key = `${playerId}:${older.trackId}:${newer.trackId}`;
        const seen = found.get(key);
        if (seen) {
          seen.startT = Math.min(seen.startT, startT);
          seen.endT = Math.max(seen.endT, endT);
        } else {
          found.set(key, { playerId, older: older.trackId, newer: newer.trackId, startT, endT });
        }
      }
    }
  }
  return [...found.values()].sort((a, b) => a.startT - b.startT || a.older - b.older);
}

/** One clash's identity: the player and the two tracks. */
export function conflictKey(c: { playerId: string; older: number; newer: number }): string {
  return `${c.playerId}:${c.older}:${c.newer}`;
}
