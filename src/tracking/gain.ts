/**
 * Which unnamed track to ask the coach about next: the one whose name would name the most film. A name names
 * its own track, and through the link model (`links.ts`) it also makes other unnamed tracks likely to be the
 * same player (its continuation after a break, and tracks that look like it). Those are each worth their
 * seconds, weighed by how sure the suggestion would be and by how much it adds over what is already
 * suggested for them.
 *
 * The gain is measured by asking the link model itself: the candidate is given a stand-in name nobody else
 * has, and the suggestions for that stand-in are what its name would bring. Nothing is named here.
 */
import type { Suggestion, TrackEnds, TrackLabel } from "./labels";
import { suggestLabels, type LinkParams } from "./links";

export interface GainInput {
  /** The tracks suggestions are made among (hidden ones left out), with looks as the link model learned them. */
  pool: TrackEnds[];
  labels: TrackLabel[];
  sceneCuts: number[];
  aspect: number;
  params: LinkParams;
  rejected?: Map<string, Set<number>>;
  /** What is suggested now, so a track already suggested surely adds little. */
  current?: ReadonlyMap<number, Suggestion>;
  /** Tracks that cannot be named (hidden, the other team): their seconds count for nothing. */
  notToName?: ReadonlySet<number>;
}

export interface TrackGain {
  trackId: number;
  /** The track's own seconds. */
  own: number;
  /** Seconds of other tracks its name would probably bring, weighed by confidence. */
  brought: number;
  total: number;
}

const STAND_IN = "\u0000stand-in";

/**
 * A brought second against one of the track's own: it still costs a click when its point comes, and the model
 * is sometimes wrong. 0.3 on the naming check of the 8 practice films (`scripts/naming-check.ts --hand gain`,
 * 2026-12-06): 32.3% named at 5 clicks a point against 31.5% for the longest track first, better on 4 films and
 * worse on none, no more wrong names; 1 (25% below on 3 films) and 3 were worse.
 */
export const BROUGHT_WEIGHT = 0.3;

/** How many of the queue's first tracks are weighed by their gain (each costs a run of the link model). */
export const GAIN_SHORTLIST = 10;

/** How sure a suggestion is for one player: its own confidence, or a share of it when offered with another. */
function sureFor(s: Suggestion | undefined, playerId: string): number {
  if (!s) return 0;
  if (s.playerId === playerId) return s.alternative ? s.confidence / 2 : s.confidence;
  if (s.alternative?.playerId === playerId) return s.alternative.confidence / 2;
  return 0;
}

/** The best already suggested player's sureness for a track (a single name only). */
function sureNow(s: Suggestion | undefined): number {
  return s && !s.alternative ? s.confidence : 0;
}

/** The gain of naming each candidate, highest first. */
export function namingGains(candidates: readonly TrackEnds[], input: GainInput): TrackGain[] {
  const { pool, labels, sceneCuts, aspect, params, rejected = new Map(), notToName = new Set() } = input;
  const current = input.current ?? suggestLabels(pool, labels, sceneCuts, aspect, params, rejected);
  const span = new Map(pool.map((t) => [t.trackId, t.lastT - t.firstT]));
  const labelled = new Set(labels.map((l) => l.trackId));
  const out: TrackGain[] = [];
  for (const c of candidates) {
    const own = c.lastT - c.firstT;
    const standIn: TrackLabel = { id: STAND_IN, trackId: c.trackId, playerId: STAND_IN, startT: c.firstT, endT: c.lastT };
    const after = suggestLabels(pool, [...labels, standIn], sceneCuts, aspect, params, rejected);
    let brought = 0;
    for (const [trackId, s] of after) {
      if (trackId === c.trackId || labelled.has(trackId) || notToName.has(trackId)) continue;
      const p = sureFor(s, STAND_IN);
      if (p <= 0) continue;
      brought += (span.get(trackId) ?? 0) * p * (1 - sureNow(current.get(trackId)));
    }
    out.push({ trackId: c.trackId, own, brought, total: own + BROUGHT_WEIGHT * brought });
  }
  return out.sort((a, b) => b.total - a.total || a.trackId - b.trackId);
}
