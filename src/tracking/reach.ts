/**
 * How far a name would carry: naming an unnamed track also names, through the break suggestions, the
 * tracks it clearly breaks into. Each unnamed track's reach is its own length plus that of its clear
 * successor's, and so on: a successor starts within maxGapSec of its end, in the same shot, and the pair is
 * each other's best link by `linkLogLikelihood` (looks included) and beats "someone else" by `minLogRatio`.
 * "Next to name" pauses where the unnamed people on screen reach furthest, so each click names the most film.
 */
import type { TrackEnds } from "./labels";
import { DEFAULT_LINKS, elseLogLikelihood, linkLogLikelihood, lookDistance, lookLogRatio, type LinkParams } from "./links";

/** A link must beat "someone else" by this much (log): about 9 to 1 at the default. */
export const REACH_MIN_LOG_RATIO = Math.log(9);

/** Seconds each track's name would cover, keyed by track id. `tracks` are the unnamed ones. */
export function chainReach(
  tracks: readonly TrackEnds[],
  sceneCuts: readonly number[],
  aspect: number,
  params: LinkParams = DEFAULT_LINKS,
  minLogRatio = REACH_MIN_LOG_RATIO,
): Map<number, number> {
  const byStart = [...tracks].sort((a, b) => a.firstT - b.firstT);
  const best = new Map<number, { id: number; score: number }>(); // a -> best successor
  const bestPrev = new Map<number, { id: number; score: number }>(); // b -> best predecessor
  for (const a of tracks) {
    for (const b of byStart) {
      if (b.firstT <= a.lastT) continue;
      if (b.firstT - a.lastT > params.maxGapSec) break;
      if (sceneCuts.some((c) => a.lastT < c && c <= b.firstT)) continue;
      const d = lookDistance(a.lastLook ?? a.look, b.firstLook ?? b.look);
      const score =
        linkLogLikelihood(a, b, aspect, params) +
        (d === null ? 0 : lookLogRatio(d, params)) -
        (Math.log(params.elsePrior) + elseLogLikelihood(b, aspect, params));
      if (score < minLogRatio) continue;
      if (score > (best.get(a.trackId)?.score ?? -Infinity)) best.set(a.trackId, { id: b.trackId, score });
      if (score > (bestPrev.get(b.trackId)?.score ?? -Infinity)) bestPrev.set(b.trackId, { id: a.trackId, score });
    }
  }
  const byId = new Map(tracks.map((t) => [t.trackId, t]));
  const reach = new Map<number, number>();
  const of = (id: number): number => {
    const known = reach.get(id);
    if (known !== undefined) return known;
    const t = byId.get(id)!;
    reach.set(id, t.lastT - t.firstT); // successors start later, so no cycles; set first anyway
    const next = best.get(id);
    const total = t.lastT - t.firstT + (next && bestPrev.get(next.id)?.id === id ? of(next.id) : 0);
    reach.set(id, total);
    return total;
  };
  for (const t of tracks) of(t.trackId);
  return reach;
}
