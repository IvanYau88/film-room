/**
 * Replay naming: how many clicks would the coach's names on a film have taken with the suggestions, and how
 * often were the suggestions wrong? The coach's finished names are the answer key. A simulated coach names
 * the film shot by shot, in order, with every earlier shot already named:
 *
 * - each round, every suggestion on a track the coach named is answered: the right name (alone or as one of
 *   the two offered) is one click, a wrong one is a "Not them" click and is remembered as a rejection;
 * - when a round brings no right suggestion, the coach names by hand (two clicks a track: the track, then the
 *   name), and the suggestions are worked out again. `pick` says what: "longest", the longest unnamed track;
 *   "busiest", every unnamed person at the moment with the most of them (the app's "Next to name");
 *   "reach", every unnamed person at the moment whose names would carry furthest (`reach.ts`).
 *
 * Accepting a whole round at once is a little kinder than one click at a time. A track is judged by the name
 * at its start, and naming it gives it all the coach's names for it (a swap inside it costs no extra click,
 * also a little kind). Tracks the coach never
 * named, and hidden ones, are only context. Use it to compare link settings on the same film, not as an
 * absolute.
 */
import { labelAt, type TrackEnds, type TrackLabel } from "./labels";
import { DEFAULT_LINKS, linkContext, ranked, shortlist, suggestLabels, type LinkParams } from "./links";
import { learnLooks } from "./look-metric";
import { busiestMoment, type Gap } from "./progress";
import { chainReach } from "./reach";

export type GapBin = "overlap" | "0-1" | "1-3" | "3-8" | "8+";
const gapBin = (gap: number): GapBin => (gap < 0 ? "overlap" : gap < 1 ? "0-1" : gap < 3 ? "1-3" : gap < 8 ? "3-8" : "8+");

export type ReplayPick = "longest" | "busiest" | "reach";

export interface ReplayOptions {
  hidden?: ReadonlySet<number>;
  /** Stop after the shot that passes this time (Date.now()), for a request with a time limit. */
  deadline?: number;
  pick?: ReplayPick;
  /**
   * Shots before this one are named for free and not counted: to test a model trained on the earlier shots
   * (looks learned from names) on the later ones only.
   */
  fromShot?: number;
  /**
   * Sure ones first: before the coach opens a box, the other unnamed people on screen whose best player is
   * at least `minLog` (log weight over "someone else") and `minMargin` ahead of their second are taken as
   * that player for now, so they drop out of this box's list; repeated until nothing more is sure.
   */
  cascade?: { minLog: number; minMargin: number };
  /**
   * The point's lineup: once at least `minNamed` players are named in a shot, a player not named in it is
   * `penalty` (log weight) less likely for the box being named, since a point keeps the same people.
   */
  lineup?: { minNamed: number; penalty: number };
}

export interface ReplayResult {
  /** Tracks the coach named (the answer key). */
  named: number;
  /** Named by accepting a suggestion. */
  accepted: number;
  /** ...of which the right name was the second of two offered. */
  acceptedSecond: number;
  /** Named by hand. */
  byHand: number;
  /** Suggestions whose name (both names, for a choice) was wrong. */
  wrong: number;
  clicks: number;
  /**
   * Tracks that are a player's first named track in their shot: nothing in the shot leads to them, so only
   * the look (from other shots) can suggest them. The rest follow a break inside the shot.
   */
  firstInShot: number;
  /** ...of which accepted from a suggestion. */
  firstAccepted: number;
  /**
   * Tracks after a break inside the shot that were named by hand, by the time from the end of the player's
   * latest named track to their start: "overlap" when that track is still on screen (the tracker followed the
   * player twice, or swapped), else seconds.
   */
  byHandGaps: Record<GapBin, number>;
  /**
   * Tracks the coach never named that got a suggestion at some point (a bench player, a fragment): noise the
   * coach can ignore, but more of it hides the suggestions that matter.
   */
  suggestedUnnamed: number;
  /**
   * Tracks named by hand whose player was first, or among the first three, of the picker's shortlist
   * (`shortlist`) when the coach opened it: one click on a shortlisted name instead of finding it in the roster.
   */
  byHandTop1: number;
  byHandTop3: number;
  /** With `cascade`: people taken as a player for now, and how many of those were that player. */
  cascadeLocks?: number;
  cascadeRight?: number;
  /** Shots with at least one named track. */
  namedShots: number;
  /** Shots replayed; fewer than `shots` when the time ran out. */
  shotsDone: number;
  shots: number;
}

const BY_HAND_CLICKS = 2;
/** A shot that still has tracks to name after this many rounds is finished by hand. */
const MAX_ROUNDS = 400;

export function replayNaming(
  tracks: TrackEnds[],
  finalLabels: TrackLabel[],
  sceneCuts: number[],
  aspect: number,
  params: LinkParams = DEFAULT_LINKS,
  { hidden = new Set(), deadline = Infinity, pick = "longest", fromShot = 0, cascade, lineup }: ReplayOptions = {},
): ReplayResult {
  const visible = tracks.filter((t) => !hidden.has(t.trackId));
  const truth = new Map<number, string>();
  for (const t of visible) {
    const l = labelAt(finalLabels, t.trackId, t.firstT);
    if (l) truth.set(t.trackId, l.playerId);
  }
  const cuts = [...sceneCuts].sort((a, b) => a - b);
  const shotOf = (t: number) => {
    let i = 0;
    while (i < cuts.length && cuts[i]! <= t) i++;
    return i;
  };
  const byShot = new Map<number, TrackEnds[]>();
  for (const t of visible) {
    const s = shotOf(t.firstT);
    byShot.set(s, [...(byShot.get(s) ?? []), t]);
  }

  const result: ReplayResult = {
    named: 0,
    accepted: 0,
    acceptedSecond: 0,
    byHand: 0,
    wrong: 0,
    clicks: 0,
    firstInShot: 0,
    firstAccepted: 0,
    suggestedUnnamed: 0,
    byHandTop1: 0,
    byHandTop3: 0,
    ...(cascade ? { cascadeLocks: 0, cascadeRight: 0 } : {}),
    byHandGaps: { overlap: 0, "0-1": 0, "1-3": 0, "3-8": 0, "8+": 0 },
    namedShots: 0,
    shotsDone: 0,
    shots: byShot.size,
  };
  const labels: TrackLabel[] = [];
  const rejected = new Map<string, Set<number>>();
  // Earlier shots' named tracks; their unnamed ones cannot continue into a later shot and only cost time.
  const seen: TrackEnds[] = [];
  // Naming a track gives it the coach's names as they are, time ranges included: a track the coach named only
  // until a swap stays unnamed after it, so the player it lost is not busy there.
  const finalByTrack = new Map<number, TrackLabel[]>();
  for (const l of finalLabels) finalByTrack.set(l.trackId, [...(finalByTrack.get(l.trackId) ?? []), l]);
  const name = (t: TrackEnds) => labels.push(...(finalByTrack.get(t.trackId) ?? []));

  const noise = new Set<number>();
  for (const shot of [...byShot.keys()].sort((a, b) => a - b)) {
    if (Date.now() > deadline) break;
    const inShot = byShot.get(shot)!;
    const shotStart = shot === 0 ? -Infinity : cuts[shot - 1]!;
    if (shot < fromShot) {
      for (const t of inShot) if (truth.has(t.trackId)) name(t);
      seen.push(...inShot.filter((t) => truth.has(t.trackId)));
      continue;
    }
    const todo = new Set(inShot.filter((t) => truth.has(t.trackId)).map((t) => t.trackId));
    result.named += todo.size;
    if (todo.size) result.namedShots++;
    // Each player's earliest named track in the shot.
    const firsts = new Set<number>();
    const earliest = new Map<string, TrackEnds>();
    for (const t of inShot) {
      const p = truth.get(t.trackId);
      if (!p) continue;
      const e = earliest.get(p);
      if (!e || t.firstT < e.firstT) earliest.set(p, t);
    }
    for (const t of earliest.values()) firsts.add(t.trackId);
    result.firstInShot += firsts.size;
    const learned = learnLooks([...seen, ...inShot], labels, cuts, params);
    const learnedById = new Map(learned.tracks.map((t) => [t.trackId, t]));
    const pool = learned.tracks;
    for (let round = 0; todo.size > 0; round++) {
      let right = 0;
      if (round < MAX_ROUNDS) {
        const suggestions = suggestLabels(pool, labels, cuts, aspect, learned.params, rejected);
        for (const t of inShot) if (!truth.has(t.trackId) && suggestions.has(t.trackId)) noise.add(t.trackId);
        for (const id of todo) {
          const s = suggestions.get(id);
          if (!s) continue;
          const want = truth.get(id)!;
          result.clicks++;
          const t = learnedById.get(id)!;
          if (s.playerId === want || s.alternative?.playerId === want) {
            name(t);
            todo.delete(id);
            result.accepted++;
            if (firsts.has(id)) result.firstAccepted++;
            if (s.playerId !== want) result.acceptedSecond++;
            right++;
          } else {
            result.wrong++;
            for (const p of [s.playerId, s.alternative?.playerId]) {
              if (!p) continue;
              const set = rejected.get(p) ?? new Set<number>();
              set.add(id);
              rejected.set(p, set);
            }
          }
        }
      }
      if (right > 0 || todo.size === 0) continue;
      // Nothing right to accept: name by hand.
      for (const t of byHand(pick, [...todo].map((id) => learnedById.get(id)!), cuts, aspect, learned.params)) {
        const player = truth.get(t.trackId)!;
        // The coach names them one at a time, so each name rules that player out for the next.
        const tentative = cascade ? sureOnes(pool, labels, cuts, aspect, learned.params, rejected, t, cascade) : [];
        if (cascade) {
          for (const l of tentative) {
            if (!truth.has(l.trackId)) continue; // never named by the coach: cannot be checked
            result.cascadeLocks!++;
            if (truth.get(l.trackId) === l.playerId) result.cascadeRight!++;
          }
        }
        const lctx = linkContext(pool, [...labels, ...tentative], cuts, aspect, learned.params, rejected);
        let order = shortlist(lctx, t);
        if (lineup) {
          // minNamed 0: the whole lineup is known up front (the coach ticks who is on the point first).
          const inShotNamed =
            lineup.minNamed === 0
              ? new Set(inShot.map((x) => truth.get(x.trackId)).filter((p): p is string => p !== undefined))
              : new Set(labels.filter((l) => l.startT >= shotStart && shotOf(l.startT) === shot).map((l) => l.playerId));
          if (inShotNamed.size >= lineup.minNamed && inShotNamed.size > 0) {
            order = ranked(lctx, t)
              .map((o) => ({ ...o, w: o.logWeight - (inShotNamed.has(o.playerId) ? 0 : lineup.penalty) }))
              .sort((a, b) => b.w - a.w)
              .slice(0, 3)
              .map((o) => o.playerId);
          }
        }
        const listed = order.indexOf(player);
        if (listed === 0) result.byHandTop1++;
        if (listed >= 0) result.byHandTop3++;
        if (!firsts.has(t.trackId)) {
          const before = labels.filter((l) => l.playerId === player && l.startT < t.firstT && l.startT >= shotStart);
          if (before.length) result.byHandGaps[gapBin(t.firstT - Math.max(...before.map((l) => l.endT)))]++;
        }
        name(t);
        todo.delete(t.trackId);
        result.byHand++;
        result.clicks += BY_HAND_CLICKS;
      }
    }
    seen.push(...inShot.filter((t) => truth.has(t.trackId)));
    result.shotsDone++;
  }
  result.suggestedUnnamed = noise.size;
  return result;
}

/**
 * The other unnamed people on screen with `b` that are sure enough to take as a player for now (whole-track
 * labels, never shown as names): the surest first, each ruling its player out for the rest.
 */
function sureOnes(
  pool: TrackEnds[],
  labels: TrackLabel[],
  cuts: number[],
  aspect: number,
  params: LinkParams,
  rejected: Map<string, Set<number>>,
  b: TrackEnds,
  { minLog, minMargin }: { minLog: number; minMargin: number },
): TrackLabel[] {
  const named = new Set(labels.map((l) => l.trackId));
  const others = pool.filter((o) => o.trackId !== b.trackId && !named.has(o.trackId) && o.firstT < b.lastT && b.firstT < o.lastT);
  const locked: TrackLabel[] = [];
  for (;;) {
    const ctx = linkContext(pool, [...labels, ...locked], cuts, aspect, params, rejected);
    let best: { t: TrackEnds; playerId: string; score: number } | null = null;
    for (const o of others) {
      if (locked.some((l) => l.trackId === o.trackId)) continue;
      const [first, second] = ranked(ctx, o);
      if (!first || first.logWeight < minLog) continue;
      const margin = first.logWeight - (second?.logWeight ?? 0);
      if (margin < minMargin) continue;
      if (!best || first.logWeight > best.score) best = { t: o, playerId: first.playerId, score: first.logWeight };
    }
    if (!best) return locked;
    locked.push({ id: `sure-${best.t.trackId}`, trackId: best.t.trackId, playerId: best.playerId, startT: best.t.firstT, endT: best.t.lastT });
  }
}

/** The tracks the simulated coach names by hand, from the unnamed ones of a shot (at least one). */
function byHand(pick: ReplayPick, unnamed: TrackEnds[], cuts: number[], aspect: number, params: LinkParams): TrackEnds[] {
  const longest = () => [unnamed.reduce((a, b) => (b.lastT - b.firstT > a.lastT - a.firstT ? b : a))];
  if (pick === "longest") return longest();
  const reach = pick === "reach" ? chainReach(unnamed, cuts, aspect, params) : null;
  const gaps: Gap[] = unnamed.map((t) => [t.firstT, t.lastT, reach?.get(t.trackId) ?? 1]);
  const at = busiestMoment(gaps, -Infinity, Infinity);
  const here = at ? unnamed.filter((t) => t.firstT <= at.t && at.t <= t.lastT) : [];
  return here.length ? here : longest();
}
