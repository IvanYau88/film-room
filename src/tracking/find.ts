/**
 * "Find all of <name>": every unnamed track across the film that is likely the named player, most likely
 * first, for the coach to check in one list. Nothing here names anyone; the coach accepts or rejects.
 *
 * Tracks are weighed with the same model as the break suggestions (`links.ts`): motion from the player's
 * last named track when it starts shortly after, and the look against every named player's look, against
 * "someone else", jointly for tracks on screen at the same time. Two tracks on screen together cannot both
 * be the player, so a track that overlaps a likelier one in the list is marked as conflicting with it and
 * is left out of "Accept all".
 */
import type { TrackEnds, TrackLabel } from "./labels";
import { DEFAULT_LINKS, jointPosteriors, linkContext, queryFor, queryPosterior, type LinkParams, type Query } from "./links";

/** Tracks this fraction of minScore likely on their own are weighed together before the list is cut. */
const SHORTLIST = 0.25;

export interface FindParams {
  /** Tracks at least this likely are "likely": listed first, and what "Accept all" names. */
  minScore: number;
  /** At most this many likely tracks are listed. */
  maxRows: number;
  /**
   * Below them, up to maxMaybe tracks at least this likely are listed for the coach to check one by one:
   * when a player's named tracks are few or untypical (a shirt looks different under other lights), one
   * "Yes" there sharpens their look for the rest.
   */
  maybeScore: number;
  maxMaybe: number;
}

export const DEFAULT_FIND: FindParams = { minScore: 0.2, maxRows: 60, maybeScore: 0.05, maxMaybe: 10 };

export interface FindCandidate {
  trackId: number;
  /** File time. */
  firstT: number;
  lastT: number;
  /** How likely the track is the player, 0 to 1. */
  score: number;
  /** At least FindParams.minScore: part of "Accept all". Otherwise only worth a look. */
  likely: boolean;
  /** "continues": starts shortly after one of the player's named tracks; "looks": only the look links it. */
  via: "continues" | "looks";
  /** A likelier track in the list that is on screen at the same time; this one cannot also be the player. */
  conflictsWith: number | null;
}

export interface FindResult {
  candidates: FindCandidate[];
  /** The player has no named track with a look, so only tracks right after their named ones can be found. */
  noLook: boolean;
}

/** The unnamed tracks most likely to be `playerId`. */
export function findPlayer(
  playerId: string,
  tracks: TrackEnds[],
  labels: TrackLabel[],
  sceneCuts: number[],
  aspect: number,
  rejected: Map<string, Set<number>> = new Map(),
  params: LinkParams = DEFAULT_LINKS,
  find: FindParams = DEFAULT_FIND,
): FindResult {
  const ctx = linkContext(tracks, labels, sceneCuts, aspect, params, rejected);
  const named = new Set(labels.map((l) => l.trackId));
  // Tracks with any real chance of being the player, each with the player kept among its options. They
  // are then weighed together: of several new tracks where the player vanished, at most one is them.
  const queries: Query[] = [];
  for (const b of tracks) {
    if (named.has(b.trackId)) continue;
    const q = queryFor(ctx, b, playerId);
    const k = q?.options.findIndex((o) => o.playerId === playerId) ?? -1;
    if (q && k >= 0 && queryPosterior(q)[k]! >= find.maybeScore * SHORTLIST) queries.push(q);
  }
  const scored: Array<Omit<FindCandidate, "conflictsWith" | "likely">> = [];
  for (const [q, posterior] of jointPosteriors(queries, ctx.params)) {
    const k = q.options.findIndex((o) => o.playerId === playerId);
    const score = posterior[k] ?? 0;
    if (score < find.maybeScore) continue;
    const b = q.track;
    scored.push({
      trackId: b.trackId,
      firstT: b.firstT,
      lastT: b.lastT,
      score,
      via: q.options[k]!.far ? "looks" : "continues",
    });
  }
  scored.sort((x, y) => y.score - x.score || x.firstT - y.firstT);
  const listed: FindCandidate[] = [];
  let likely = 0;
  let maybe = 0;
  for (const c of scored) {
    const isLikely = c.score >= find.minScore;
    if (isLikely ? likely >= find.maxRows : maybe >= find.maxMaybe) continue;
    const blocker = listed.find((o) => o.conflictsWith === null && o.firstT <= c.lastT && c.firstT <= o.lastT);
    listed.push({ ...c, likely: isLikely, conflictsWith: blocker?.trackId ?? null });
    if (blocker) continue;
    if (isLikely) likely++;
    else maybe++;
  }
  return {
    candidates: listed,
    noLook: !ctx.playerLooks.has(playerId),
  };
}
