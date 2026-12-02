/**
 * Settling "same name on two boxes" (`conflicts.ts`) and keeping it from happening.
 *
 * Existing clashes: the box that looks more like the player around the clash keeps the name; the other loses it
 * only over the clash (`proposeFix`). Sure fixes can be applied in one click; the rest stay for the coach.
 *
 * New names (`exclusiveName`): a player is in one place at a time, so naming a box never leaves the name on a
 * second box at the same moment. Where the coach was looking, the new name wins and the other box gives it up;
 * elsewhere (a whole-track name reaching into a stretch the coach did not look at), the new name stops short.
 */
import type { NameConflict } from "./conflicts";
import type { TrackEnds, TrackLabel } from "./labels";
import { DEFAULT_LINKS, lookDistance, lookLogRatio, medianLook, type LinkParams } from "./links";

export interface Span {
  trackId: number;
  startT: number;
  endT: number;
}

/** A leftover piece of a name shorter than this next to a cleared stretch goes with it. */
export const EDGE_SEC = 1;
/** Within this of a track's end, the clash is judged on the look of that end (`firstLook`/`lastLook`). */
const END_SEC = 1.5;
/**
 * Log-odds gap between the two boxes' looks for a fix to count as sure. On 8 named practices, with a teammate's
 * name put on a box beside them, the right box kept it 99.7% of the time at this gap (61% of clashes reached it).
 */
export const SURE_MARGIN = 2;
/** Other named tracks of the player needed for a sure fix: one could itself be someone else. */
const MIN_LOOKS = 2;

/** Spans of `playerId` on track `trackId` within [startT, endT], widened over leftovers under EDGE_SEC. */
export function clearSpans(labels: readonly TrackLabel[], trackId: number, playerId: string, startT: number, endT: number): Span[] {
  const out: Span[] = [];
  for (const l of labels) {
    if (l.trackId !== trackId || l.playerId !== playerId) continue;
    let s = Math.max(l.startT, startT);
    let e = Math.min(l.endT, endT);
    if (e <= s) continue;
    if (s - l.startT < EDGE_SEC) s = l.startT;
    if (l.endT - e < EDGE_SEC) e = l.endT;
    out.push({ trackId, startT: s, endT: e });
  }
  return out;
}

/**
 * Name `trackId` as `playerId` over `range` with the player on no other box at the same time. `at` is where the
 * coach was looking (file time). A clash containing `at` is cleared from the other box; any other clash cuts the
 * new range short at it. Labels on hidden tracks are ignored, as in `nameConflicts`.
 */
export function exclusiveName(
  labels: readonly TrackLabel[],
  hidden: ReadonlySet<number>,
  trackId: number,
  playerId: string,
  range: { startT: number; endT: number },
  at: number,
): { range: { startT: number; endT: number }; clears: Span[] } {
  const others = labels.filter((l) => l.playerId === playerId && l.trackId !== trackId && !hidden.has(l.trackId));
  let { startT, endT } = range;
  // Clashes away from where the coach looked: the new name stops at them.
  for (const l of others) {
    const s = Math.max(l.startT, startT);
    const e = Math.min(l.endT, endT);
    if (e <= s || (s <= at && at <= e)) continue;
    if (e <= at) startT = Math.max(startT, e);
    else endT = Math.min(endT, s);
  }
  const clears: Span[] = [];
  for (const l of others) {
    const s = Math.max(l.startT, startT);
    const e = Math.min(l.endT, endT);
    if (e > s) clears.push(...clearSpans([l], l.trackId, playerId, s, e));
  }
  return { range: { startT, endT }, clears };
}

export interface ConflictFix {
  /** The track that keeps the name, and the one that gives it up over `clears`. */
  keeper: number;
  loser: number;
  clears: Span[];
  /** Log-odds gap between the keeper's and the loser's look (null: a look is missing). */
  margin: number | null;
  sure: boolean;
}

function lookNear(t: TrackEnds, startT: number, endT: number): number[] | null | undefined {
  if (t.lastT - endT < END_SEC) return t.lastLook ?? t.look;
  if (startT - t.firstT < END_SEC) return t.firstLook ?? t.look;
  return t.look;
}

/** The player's look from their named tracks other than `except`, and how many tracks it comes from. */
export function playerLookWithout(
  byId: ReadonlyMap<number, TrackEnds>,
  labels: readonly TrackLabel[],
  playerId: string,
  except: ReadonlySet<number>,
  hidden: ReadonlySet<number>,
  params: LinkParams = DEFAULT_LINKS,
): { look: number[] | null; count: number } {
  const looks: number[][] = [];
  const seen = new Set<number>();
  for (const l of labels) {
    if (l.playerId !== playerId || except.has(l.trackId) || hidden.has(l.trackId) || seen.has(l.trackId)) continue;
    const t = byId.get(l.trackId);
    if (!t?.look) continue;
    const span = t.lastT - t.firstT;
    const cover = Math.min(l.endT, t.lastT) - Math.max(l.startT, t.firstT);
    if (span > 0 && cover < params.lookMinCover * span) continue;
    seen.add(l.trackId);
    looks.push(t.look);
  }
  return { look: medianLook(looks), count: looks.length };
}

/** Which box keeps the name in one clash, by looks; null when a track is gone from the tracking. */
export function proposeFix(
  c: NameConflict,
  byId: ReadonlyMap<number, TrackEnds>,
  labels: readonly TrackLabel[],
  hidden: ReadonlySet<number> = new Set(),
  params: LinkParams = DEFAULT_LINKS,
): ConflictFix | null {
  const older = byId.get(c.older);
  const newer = byId.get(c.newer);
  if (!older || !newer) return null;
  const player = playerLookWithout(byId, labels, c.playerId, new Set([c.older, c.newer]), hidden, params);
  const score = (t: TrackEnds) => {
    const d = lookDistance(lookNear(t, c.startT, c.endT), player.look);
    return d === null ? null : lookLogRatio(d, params);
  };
  const so = score(older);
  const sn = score(newer);
  // With no looks to go on, the newer box is the guess: usually the tracker's restart on the player after the
  // older box jumped to someone else. Never sure.
  const olderKeeps = so === null || sn === null ? false : so >= sn;
  const margin = so === null || sn === null ? null : Math.abs(so - sn);
  const [keeper, loser] = olderKeeps ? [c.older, c.newer] : [c.newer, c.older];
  return {
    keeper,
    loser,
    clears: clearSpans(labels, loser, c.playerId, c.startT, c.endT),
    margin,
    sure: margin !== null && margin >= SURE_MARGIN && player.count >= MIN_LOOKS,
  };
}
