/**
 * "Find all of <name>": every unnamed track across the film that is likely the named player, most likely
 * first, for the coach to check in one list. Nothing here names anyone; the coach accepts or rejects.
 *
 * Tracks are weighed with the same model as the break suggestions (`links.ts`): motion from the player's
 * last named track when it starts shortly after, and the look against every named player's look, against
 * "someone else", jointly for tracks on screen at the same time. Two tracks on screen together cannot both
 * be the player, so a track that overlaps a likelier one in the list is marked as conflicting with it and
 * is left out of "Accept all". A track on screen while the player is named on another box cannot be them either,
 * and accepting it is refused, so it is not listed.
 */
import type { TrackEnds, TrackLabel } from "./labels";
import { DEFAULT_LINKS, jointPosteriors, linkContext, queryFor, queryPosterior, type LinkParams, type Query } from "./links";
import { DEFAULT_NUMBER_RULES, numberMatches, saysOtherNumber, type NumberRules } from "./numbers";

/** Jersey numbers for "Find all": the player's own, and every number worn on their team. */
export interface FindNumbers {
  own: string | null;
  roster: ReadonlySet<string>;
  rules?: NumberRules;
}

/**
 * How likely a track is the player when it says their number on its own (`numbers.ts`), and when another
 * track saying it is on screen at the same moment (then only worth a look).
 */
export const NUMBER_SCORE = 0.97;
export const AMBIGUOUS_NUMBER_SCORE = 0.1;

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
  /**
   * Part of "Accept all" (unless it conflicts): at least FindParams.minScore, and not on screen with a likelier track
   * that was left out because the player is named elsewhere. Otherwise only worth a look.
   */
  likely: boolean;
  /**
   * "continues": starts shortly after one of the player's named tracks; "looks": only the look links it;
   * "number": the player's jersey number was read on it (`numbers.ts`).
   */
  via: "continues" | "looks" | "number";
  /** For "number": how many reads said the number, and by how many it led the next number. */
  number?: { read: string; votes: number; margin: number };
  /**
   * A track in the list that is on screen at the same time, so only one of them can be the player: the likelier one,
   * unless this row was held back by a track left out of the list.
   */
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
  numbers: FindNumbers | null = null,
): FindResult {
  const ctx = linkContext(tracks, labels, sceneCuts, aspect, params, rejected);
  const named = new Set(labels.map((l) => l.trackId));
  const rules = numbers?.rules ?? DEFAULT_NUMBER_RULES;
  // A track that clearly wears a teammate's number is that teammate, whatever the look says.
  const othersNumber = (b: TrackEnds) => numbers !== null && saysOtherNumber(b, numbers.own, numbers.roster, rules);
  // Tracks with any real chance of being the player, each with the player kept among its options. They
  // are then weighed together: of several new tracks where the player vanished, at most one is them.
  const queries: Query[] = [];
  for (const b of tracks) {
    if (named.has(b.trackId) || othersNumber(b)) continue;
    const q = queryFor(ctx, b, playerId);
    const k = q?.options.findIndex((o) => o.playerId === playerId) ?? -1;
    if (q && k >= 0 && queryPosterior(q)[k]! >= find.maybeScore * SHORTLIST) queries.push(q);
  }
  const scored: Array<Omit<FindCandidate, "conflictsWith" | "likely">> = [];
  const byNumber = new Map<number, Omit<FindCandidate, "conflictsWith" | "likely">>();
  if (numbers?.own) {
    const no = rejected.get(playerId);
    for (const m of numberMatches(numbers.own, tracks, named, rules)) {
      if (no?.has(m.trackId)) continue;
      byNumber.set(m.trackId, {
        trackId: m.trackId,
        firstT: m.firstT,
        lastT: m.lastT,
        score: m.ambiguous ? AMBIGUOUS_NUMBER_SCORE : NUMBER_SCORE,
        via: "number",
        number: { read: m.number, votes: m.votes, margin: m.margin },
      });
    }
  }
  for (const [q, posterior] of jointPosteriors(queries, ctx.params)) {
    const k = q.options.findIndex((o) => o.playerId === playerId);
    const score = posterior[k] ?? 0;
    if (score < find.maybeScore) continue;
    const b = q.track;
    const n = byNumber.get(b.trackId);
    if (n) {
      // The number is the stronger evidence, unless it is in doubt and the look is surer.
      if (n.score < score) n.score = score;
      continue;
    }
    scored.push({
      trackId: b.trackId,
      firstT: b.firstT,
      lastT: b.lastT,
      score,
      via: q.options[k]!.far ? "looks" : "continues",
    });
  }
  scored.push(...byNumber.values());
  scored.sort((x, y) => y.score - x.score || x.firstT - y.firstT);
  const together = (a: { firstT: number; lastT: number }, b: { firstT: number; lastT: number }) => a.firstT <= b.lastT && b.firstT <= a.lastT;
  const listed: FindCandidate[] = [];
  let likely = 0;
  let maybe = 0;
  for (const c of scored) {
    const isLikely = c.score >= find.minScore;
    if (isLikely ? likely >= find.maxRows : maybe >= find.maxMaybe) continue;
    const blocker = listed.find((o) => o.conflictsWith === null && together(o, c));
    listed.push({ ...c, likely: isLikely, conflictsWith: blocker?.trackId ?? null });
    if (blocker) continue;
    if (isLikely) likely++;
    else maybe++;
  }
  // Tracks that cannot be accepted leave the list only now: dropped any earlier, a less likely track would take
  // their place, or that of a row they blocked, in "Accept all".
  const possible = listed.filter((c) => !acceptProblem(playerId, [ctx.byId.get(c.trackId)!], labels));
  const free = possible.filter((c) => c.conflictsWith === null);
  const candidates = possible.map((c) => {
    if (c.conflictsWith === null) return c;
    const blocker = free.find((o) => together(o, c));
    if (blocker) return { ...c, conflictsWith: blocker.trackId };
    const row = { ...c, likely: false, conflictsWith: null };
    free.push(row);
    return row;
  });
  return {
    candidates,
    noLook: !ctx.playerLooks.has(playerId),
  };
}

/**
 * Why tracks cannot all be named as one player, in the coach's words, or null when they can: one is already
 * someone else's (a name given by hand is not overwritten by a list that may be out of date), or two would put the
 * player in two places at once (with each other, or with the player's other names). "Find all" and "Meet the team"
 * both check this.
 */
export function acceptProblem(playerId: string, accept: readonly TrackEnds[], labels: readonly TrackLabel[]): string | null {
  if (accept.some((t) => labels.some((l) => l.trackId === t.trackId && l.playerId !== playerId)))
    return "One of these is already named as someone else";
  const elsewhere = labels.filter((l) => l.playerId === playerId);
  for (const [i, t] of accept.entries()) {
    if (accept.slice(0, i).some((o) => o.firstT <= t.lastT && t.firstT <= o.lastT))
      return "Two of these are on screen at the same time, so they cannot both be the same player";
    if (elsewhere.some((l) => l.trackId !== t.trackId && l.startT <= t.lastT && t.firstT <= l.endT))
      return "This player is already named on another box at the same time as one of these";
  }
  return null;
}
