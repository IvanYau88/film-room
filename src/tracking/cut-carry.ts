import type { Suggestion, TrackEnds } from "./labels";

/**
 * "Same players as before the cut?": after a scene cut every track is new, and the only thing that carries a name
 * over is how the player looks (`links.ts`). Instead of a click per track, the tracks that start just after the cut
 * and whose suggestion is a single sure name are offered together; the coach confirms the group with one click and
 * turns down any wrong row with one more.
 *
 * Motion and layout say nothing here: on the named practices no track runs through a cut, box heights jump with
 * the zoom, and even fitted on the coach's own names a scale-and-shift from the last frame before a cut to the first
 * after it puts a left-out player nearest their own box only 16% of the time (IMPOSSIBLE.md).
 */
export interface CutCarryParams {
  /** Tracks that start within this many seconds after the cut. */
  windowSec: number;
  /** A suggestion this sure (joint posterior), with no second name offered, joins the group. */
  minConfidence: number;
  /** Most rows in one group, surest first; null for no limit. */
  maxPicks: number | null;
}

export const DEFAULT_CUT_CARRY: CutCarryParams = { windowSec: 2, minConfidence: 0.9, maxPicks: null };

export interface CutCarryPick {
  trackId: number;
  playerId: string;
  confidence: number;
}

/**
 * The group offered after the cut at `cutT`: the sure single-name suggestions on tracks starting in the window,
 * surest first. Tracks in `skip` (named already, or left for later) are not offered.
 */
export function cutCarryPicks(
  cutT: number,
  tracks: readonly TrackEnds[],
  suggestions: ReadonlyMap<number, Suggestion>,
  skip: ReadonlySet<number>,
  params: CutCarryParams = DEFAULT_CUT_CARRY,
): CutCarryPick[] {
  const picks: CutCarryPick[] = [];
  for (const t of tracks) {
    if (t.firstT < cutT || t.firstT >= cutT + params.windowSec || skip.has(t.trackId)) continue;
    const s = suggestions.get(t.trackId);
    if (!s || s.alternative || s.confidence < params.minConfidence) continue;
    picks.push({ trackId: t.trackId, playerId: s.playerId, confidence: s.confidence });
  }
  picks.sort((a, b) => b.confidence - a.confidence || a.trackId - b.trackId);
  return params.maxPicks === null ? picks : picks.slice(0, params.maxPicks);
}
