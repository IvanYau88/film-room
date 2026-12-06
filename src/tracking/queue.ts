/**
 * "Name players": one queue for naming a film, worked one track at a time. Names that look wrong
 * (`odd-names.ts`) come first, then the unnamed tracks, the ones worth the most named film per click first:
 * long unnamed stretches, more so when the tracker already has a single guess for them. Right after the coach
 * names a track, the tracks that look like its continuation (a suggestion from that track) come next, while
 * the player is fresh in mind. Nothing is named without the coach's answer.
 */
import type { Suggestion, TrackEnds, TrackLabel } from "./labels";
import type { OddName } from "./odd-names";
import { BROUGHT_WEIGHT } from "./gain";
import { LIKELY, VERY_LIKELY } from "./opponent-guess";

/** Tracks shorter than this are not worth a click: the queue would be mostly flicker. */
export const MIN_UNNAMED_SEC = 1.5;
/** Most tracks listed at once; the queue is fetched again after each answer. */
export const MAX_QUEUED = 150;

export type QueueItem =
  | { kind: "check"; trackId: number; startT: number; endT: number; odd: OddName }
  | {
      kind: "name";
      trackId: number;
      /** The track's span. File time. */
      startT: number;
      endT: number;
      /** Its length: what naming it adds. */
      unnamedSec: number;
      suggestion: Suggestion | null;
      /** Looks like the continuation of the track just named. */
      follows: boolean;
      /** Probably the other team (`opponent-guess.ts`): such tracks come last. */
      likelyOpponent?: boolean;
    };

export interface NamingQueue {
  items: QueueItem[];
  /** Unnamed tracks worth a click, and their seconds, over the whole film (not only those listed). */
  remaining: number;
  remainingSec: number;
  /** Unnamed tracks very probably of the other team, to mark at once ("Mark likely other team"). */
  likelyOpponents: { trackIds: number[]; seconds: number };
}

/**
 * How much naming a track is worth: its unnamed seconds, half as much again with a single confident guess,
 * plus what its name would bring to other tracks (`gain.ts`) where that was weighed.
 */
function worth(unnamedSec: number, s: Suggestion | null, brought = 0): number {
  const guess = s && !s.alternative ? s.confidence : 0;
  return unnamedSec * (1 + 0.5 * guess) + BROUGHT_WEIGHT * brought;
}

export function namingQueue({
  tracks,
  labels,
  notToName,
  suggestions,
  odd = [],
  after,
  skip = new Set(),
  opponentScore = new Map(),
  brought = new Map(),
}: {
  tracks: readonly TrackEnds[];
  labels: readonly TrackLabel[];
  /** Hidden and opponent tracks: never offered. */
  notToName: ReadonlySet<number>;
  suggestions: ReadonlyMap<number, Suggestion>;
  odd?: readonly OddName[];
  /** The track the coach just named: its continuations come first. */
  after?: number;
  /** Tracks the coach skipped in this sitting. */
  skip?: ReadonlySet<number>;
  /** How likely each unnamed track is the other team (`opponentScores`). */
  opponentScore?: ReadonlyMap<number, number>;
  /** Seconds of other tracks a track's name would bring (`namingGains`), for the tracks it was weighed for. */
  brought?: ReadonlyMap<number, number>;
}): NamingQueue {
  // Only tracks with no name at all: what is left of a partly named track is usually the far side of a swap,
  // better answered by "Check names" or the swaps list than named whole.
  const labelled = new Set(labels.map((l) => l.trackId));
  const named: Extract<QueueItem, { kind: "name" }>[] = [];
  let remaining = 0;
  let remainingSec = 0;
  const likelyOpponents: number[] = [];
  let likelySec = 0;
  for (const t of tracks) {
    if (notToName.has(t.trackId) || labelled.has(t.trackId)) continue;
    const unnamedSec = t.lastT - t.firstT;
    if (unnamedSec < MIN_UNNAMED_SEC) continue;
    remaining++;
    remainingSec += unnamedSec;
    const opp = opponentScore.get(t.trackId) ?? 0;
    if (opp >= VERY_LIKELY) {
      likelyOpponents.push(t.trackId);
      likelySec += unnamedSec;
    }
    if (skip.has(t.trackId)) continue;
    const suggestion = suggestions.get(t.trackId) ?? null;
    const follows =
      after !== undefined && (suggestion?.fromTrackId === after || suggestion?.alternative?.fromTrackId === after);
    named.push({
      kind: "name",
      trackId: t.trackId,
      startT: t.firstT,
      endT: t.lastT,
      unnamedSec,
      suggestion,
      follows,
      ...(opp >= LIKELY ? { likelyOpponent: true } : {}),
    });
  }
  named.sort(
    (a, b) =>
      Number(b.follows) - Number(a.follows) ||
      Number(a.likelyOpponent ?? false) - Number(b.likelyOpponent ?? false) ||
      (a.follows && b.follows ? a.startT - b.startT : worth(b.unnamedSec, b.suggestion, brought.get(b.trackId)) - worth(a.unnamedSec, a.suggestion, brought.get(a.trackId))),
  );
  const checks: QueueItem[] = odd
    .filter((o) => !skip.has(o.trackId))
    .map((o) => ({ kind: "check", trackId: o.trackId, startT: o.startT, endT: o.endT, odd: o }));
  // Continuations first even before checks: the coach just looked at that player.
  const follow = named.filter((n) => n.follows);
  const rest = named.filter((n) => !n.follows);
  return {
    items: [...follow, ...checks, ...rest].slice(0, MAX_QUEUED),
    remaining,
    remainingSec,
    likelyOpponents: { trackIds: likelyOpponents, seconds: likelySec },
  };
}
