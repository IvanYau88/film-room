/**
 * Which unnamed tracks are probably the other team, so naming does not keep asking about them. Two clues,
 * learned on the film itself from the coach's own answers:
 * - looks: the three most alike tracks among those already answered (named one of ours, or marked as the
 *   other team) vote;
 * - shirt colour: how often tracks of that shirt team (`TrackEnds.team`) turned out to be the other team.
 * On 11/14 (looks from `reid-cnn`), left-one-out over the 238 answered tracks: a score of 0.7 or more flagged
 * 68 of the 86 marked opponents and none of ours. A guess is only ever offered: the coach marks the tracks.
 */
import type { TrackEnds } from "./labels";
import { lookDistance } from "./links";

/** Answered tracks needed on each side before anything is guessed. */
export const MIN_EACH_SIDE = 8;
/** Neighbours that vote on looks. */
export const K = 3;
/** Weight of the looks vote; the rest is the shirt-colour rate. */
export const LOOKS_WEIGHT = 0.6;
/** From here a track is sent to the end of Name players. */
export const LIKELY = 0.7;
/** From here "Mark likely other team" offers it. */
export const VERY_LIKELY = 0.8;

export function opponentScores(
  tracks: readonly TrackEnds[],
  ours: ReadonlySet<number>,
  theirs: ReadonlySet<number>,
): Map<number, number> {
  const out = new Map<number, number>();
  const answered = tracks.filter((t) => ours.has(t.trackId) !== theirs.has(t.trackId));
  const nOurs = answered.filter((t) => ours.has(t.trackId)).length;
  if (nOurs < MIN_EACH_SIDE || answered.length - nOurs < MIN_EACH_SIDE) return out;
  // P(other team | shirt team), with one made-up answer each way so a rare shirt team stays near even.
  const rate = new Map<string, number>();
  for (const team of new Set(answered.map((t) => t.team ?? "unknown"))) {
    const same = answered.filter((t) => (t.team ?? "unknown") === team);
    rate.set(team, (same.filter((t) => theirs.has(t.trackId)).length + 1) / (same.length + 2));
  }
  const withLooks = answered.filter((t) => t.look);
  for (const t of tracks) {
    if (ours.has(t.trackId) || theirs.has(t.trackId)) continue;
    const prior = rate.get(t.team ?? "unknown") ?? 0.5;
    const near = t.look
      ? withLooks
          .map((a) => ({ a, d: lookDistance(t.look, a.look) }))
          .filter((x): x is { a: TrackEnds; d: number } => x.d !== null)
          .sort((x, y) => x.d - y.d)
          .slice(0, K)
      : [];
    const vote = near.length ? near.filter((x) => theirs.has(x.a.trackId)).length / near.length : null;
    out.set(t.trackId, vote === null ? prior : LOOKS_WEIGHT * vote + (1 - LOOKS_WEIGHT) * prior);
  }
  return out;
}
