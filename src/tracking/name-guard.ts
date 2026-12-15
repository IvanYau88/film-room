/**
 * Limiting where a whole-track name reaches, from what the coach's own names prove.
 *
 * `exclusiveName` already keeps a player off two boxes at once, but only over the clash itself: the other box
 * loses the name where the two overlap and keeps it everywhere else. A clash at the moment the coach looked
 * proves more than that. The other box was not the player there, and a tracker box does not leave one person
 * for another in open space: it changes people where two boxes cross. So the other box most likely stopped
 * being the player at its last crossing before the clash, and stayed someone else to the end of the name.
 */
import { clearSpans, exclusiveName, type Span } from "./conflict-fix";
import type { TrackLabel } from "./labels";

/** Two boxes overlapping from `startT` to `endT` (file time), as `findCrossings` finds them. */
export interface CrossingSpan {
  a: number;
  b: number;
  startT: number;
  endT: number;
}

/** The crossings of each track, earliest first. */
export function crossingsByTrack(crossings: readonly CrossingSpan[]): Map<number, CrossingSpan[]> {
  const out = new Map<number, CrossingSpan[]>();
  for (const c of crossings) {
    for (const id of [c.a, c.b]) {
      const list = out.get(id) ?? [];
      list.push(c);
      out.set(id, list);
    }
  }
  for (const list of out.values()) list.sort((x, y) => x.startT - y.startT);
  return out;
}

/**
 * Where a name on `trackId`, carried since `fromT`, most likely left the player before `beforeT`: the start of
 * the last crossing with `partner` in that stretch (the two boxes traded people), else of the last crossing with
 * anyone, else null (no crossing to blame).
 */
export function lastHandOver(
  byTrack: ReadonlyMap<number, readonly CrossingSpan[]>,
  trackId: number,
  partner: number,
  fromT: number,
  beforeT: number,
): { t: number; withPartner: boolean } | null {
  const inside = (byTrack.get(trackId) ?? []).filter((c) => c.startT >= fromT && c.startT <= beforeT);
  const withPartner = inside.filter((c) => c.a === partner || c.b === partner);
  const pick = (withPartner.length ? withPartner : inside).at(-1);
  return pick ? { t: pick.startT, withPartner: withPartner.length > 0 } : null;
}

/**
 * `exclusiveName`, with each clash at the coach's moment settled by the crossing that most likely caused it
 * (`lastHandOver`, before the moment). The other box keeps the name up to that crossing and gives it up from
 * there to the end of its name, not over the overlap only. When the crossing is with this box, the two traded
 * people there, so the new name starts there too. Without a crossing to blame, the clear is the app's.
 */
export function exclusiveNameAtCrossing(
  labels: readonly TrackLabel[],
  hidden: ReadonlySet<number>,
  trackId: number,
  playerId: string,
  range: { startT: number; endT: number },
  at: number,
  byTrack: ReadonlyMap<number, readonly CrossingSpan[]>,
): { range: { startT: number; endT: number }; clears: Span[] } {
  const base = exclusiveName(labels, hidden, trackId, playerId, range, at);
  const clears: Span[] = [];
  let startT = base.range.startT;
  for (const c of base.clears) {
    const label = labels.find(
      (l) => l.trackId === c.trackId && l.playerId === playerId && l.startT <= c.startT + 1e-9 && c.endT <= l.endT + 1e-9,
    );
    const hand = label ? lastHandOver(byTrack, c.trackId, trackId, label.startT, at) : null;
    if (!label || !hand) {
      clears.push(c);
      continue;
    }
    if (hand.withPartner) {
      startT = Math.max(startT, hand.t);
      clears.push(...clearSpans([label], c.trackId, playerId, hand.t, label.endT));
    } else {
      clears.push(...clearSpans([label], c.trackId, playerId, Math.min(hand.t, c.startT), label.endT));
    }
  }
  return { range: { startT: Math.min(startT, base.range.endT), endT: base.range.endT }, clears };
}

/** `labels` with `clears` taken out (a cleared middle splits a label in two). */
export function applyClears(labels: readonly TrackLabel[], clears: readonly Span[], playerId: string): TrackLabel[] {
  const out: TrackLabel[] = [];
  for (const l of labels) {
    let pieces: { startT: number; endT: number }[] = [{ startT: l.startT, endT: l.endT }];
    if (l.playerId === playerId) {
      for (const c of clears) {
        if (c.trackId !== l.trackId) continue;
        pieces = pieces.flatMap((p) => {
          if (c.endT <= p.startT || c.startT >= p.endT) return [p];
          const kept = [];
          if (c.startT > p.startT) kept.push({ startT: p.startT, endT: c.startT });
          if (c.endT < p.endT) kept.push({ startT: c.endT, endT: p.endT });
          return kept;
        });
      }
    }
    pieces.forEach((p, i) => out.push({ ...l, id: i === 0 ? l.id : `${l.id}:${i}`, startT: p.startT, endT: p.endT }));
  }
  return out;
}
