/**
 * Replay naming: how many clicks would the coach's names on a film have taken with the suggestions, and how
 * often were the suggestions wrong? The coach's finished names are the answer key. A simulated coach names
 * the film shot by shot, in order, with every earlier shot already named:
 *
 * - each round, every suggestion on a track the coach named is answered: the right name (alone or as one of
 *   the two offered) is one click, a wrong one is a "Not them" click and is remembered as a rejection;
 * - when a round brings no right suggestion, the coach names the longest unnamed track by hand (two clicks:
 *   the track, then the name), and the suggestions are worked out again.
 *
 * Accepting a whole round at once is a little kinder than one click at a time, and a track's name is the
 * one at its start, so tracks that swap players inside count as their first player. Tracks the coach never
 * named, and hidden ones, are only context. Use it to compare link settings on the same film, not as an
 * absolute.
 */
import { labelAt, type TrackEnds, type TrackLabel } from "./labels";
import { DEFAULT_LINKS, suggestLabels, type LinkParams } from "./links";
import { learnLooks } from "./look-metric";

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
  hidden: ReadonlySet<number> = new Set(),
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

  const result: ReplayResult = { named: truth.size, accepted: 0, acceptedSecond: 0, byHand: 0, wrong: 0, clicks: 0 };
  const labels: TrackLabel[] = [];
  const rejected = new Map<string, Set<number>>();
  const seen: TrackEnds[] = [];
  const name = (t: TrackEnds, playerId: string) =>
    labels.push({ id: `r${t.trackId}`, trackId: t.trackId, playerId, startT: t.firstT, endT: t.lastT });

  for (const shot of [...byShot.keys()].sort((a, b) => a - b)) {
    const inShot = byShot.get(shot)!;
    seen.push(...inShot);
    const todo = new Set(inShot.filter((t) => truth.has(t.trackId)).map((t) => t.trackId));
    const learned = learnLooks(seen, labels, cuts, params);
    const learnedById = new Map(learned.tracks.map((t) => [t.trackId, t]));
    const pool = seen.map((t) => learnedById.get(t.trackId) ?? t);
    for (let round = 0; todo.size > 0; round++) {
      let right = 0;
      if (round < MAX_ROUNDS) {
        const suggestions = suggestLabels(pool, labels, cuts, aspect, learned.params, rejected);
        for (const id of todo) {
          const s = suggestions.get(id);
          if (!s) continue;
          const want = truth.get(id)!;
          result.clicks++;
          const t = learnedById.get(id)!;
          if (s.playerId === want || s.alternative?.playerId === want) {
            name(t, want);
            todo.delete(id);
            result.accepted++;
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
      // Nothing right to accept: name the longest unnamed track by hand.
      const longest = [...todo].map((id) => learnedById.get(id)!).sort((a, b) => b.lastT - b.firstT - (a.lastT - a.firstT))[0]!;
      name(longest, truth.get(longest.trackId)!);
      todo.delete(longest.trackId);
      result.byHand++;
      result.clicks += BY_HAND_CLICKS;
    }
  }
  return result;
}
