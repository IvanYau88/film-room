import type { Suggestion, TrackEnds, TrackLabel } from "./labels";
import { lookDistance, medianLook } from "./links";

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
  /** Choose by the look margin (`cutCarryByMargin`) in place of `minConfidence`; null for the posterior. */
  margin?: number | null;
  /** Unnamed earlier tracks this long (s) or longer compete as players not named yet; null for none. */
  strangerSec?: number | null;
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

/**
 * The same group, chosen by the look margin instead of the link posterior: a track joins when its look is closer to
 * one named player's median look than `margin` times to any other's. On the held-out 10-21 practice every post-cut
 * track that cleared 1.5 was right (18 of 18), while the posterior's sure calls also carry motion and priors that
 * mean nothing across a camera cut. A player is offered on one track only (the clearest), since the coach's names
 * never put one player on two boxes at the start of a shot, and never on a track that overlaps one already named
 * for them.
 */
export function cutCarryByMargin(
  cutT: number,
  tracks: readonly TrackEnds[],
  labels: readonly TrackLabel[],
  allTracks: readonly TrackEnds[],
  skip: ReadonlySet<number>,
  windowSec: number,
  margin: number,
  minStrangerSec = Infinity,
): CutCarryPick[] {
  const byId = new Map(allTracks.map((t) => [t.trackId, t]));
  const looksOf = new Map<string, number[][]>();
  for (const l of labels) {
    const look = byId.get(l.trackId)?.look;
    if (look) looksOf.set(l.playerId, [...(looksOf.get(l.playerId) ?? []), look]);
  }
  const players = [...looksOf].map(([id, looks]) => ({ id, look: medianLook(looks) })).filter((p) => p.look);
  if (players.length < 2) return [];
  // Early in a film most players have no name yet, and one of them is closer to some named player than to any other
  // named player just as easily: each unnamed earlier track long enough to have a steady look stands in as "someone
  // not named yet", and must lose to the named player by the same margin.
  const namedTracks = new Set(labels.map((l) => l.trackId));
  const strangers = allTracks
    .filter((o) => o.lastT < cutT && !namedTracks.has(o.trackId) && !skip.has(o.trackId) && o.look && o.lastT - o.firstT >= minStrangerSec)
    .map((o) => ({ id: `?${o.trackId}`, look: o.look! }));
  const best = new Map<string, CutCarryPick>();
  for (const t of tracks) {
    if (t.firstT < cutT || t.firstT >= cutT + windowSec || skip.has(t.trackId) || !t.look) continue;
    const dist = (ps: { id: string; look: number[] | null }[]) =>
      ps
        .map((p) => ({ id: p.id, d: lookDistance(t.look, p.look) }))
        .filter((x): x is { id: string; d: number } => x.d !== null)
        .sort((a, b) => a.d - b.d);
    const ds = dist(players);
    if (ds.length < 2 || ds[1]!.d < margin * ds[0]!.d) continue;
    // A player's own unnamed pieces sit next to their named look, so a stranger only has to be no closer.
    const nearestStranger = dist(strangers)[0];
    if (nearestStranger && nearestStranger.d < ds[0]!.d) continue;
    const pid = ds[0]!.id;
    const busy = labels.some((l) => l.playerId === pid && l.startT <= t.lastT && t.firstT <= l.endT);
    if (busy) continue;
    const ratio = ds[1]!.d / Math.max(ds[0]!.d, 1e-9);
    const prev = best.get(pid);
    if (!prev || ratio > prev.confidence) best.set(pid, { trackId: t.trackId, playerId: pid, confidence: ratio });
  }
  return [...best.values()].sort((a, b) => b.confidence - a.confidence || a.trackId - b.trackId);
}
