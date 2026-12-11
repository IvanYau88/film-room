/**
 * Per-player numbers from the names given so far (README "Stats from the names so far"): in how many of the
 * film's clips the names put each player on screen, and how many throws they threw and caught. A film is rarely
 * all named, so the numbers come with the share of tracked time named, and grow as the coach names more.
 * Coach only: a player's own page shows only their accepted clips.
 */
import type { TrackLabel } from "./labels";
import type { Throw } from "./throws";

export interface PlayerSoFar {
  playerId: string;
  /** The film's saved clips in which a track named as them is on screen. */
  clips: number;
  /** Throws they threw, and caught (an incomplete throw has no receiver). */
  throws: number;
  catches: number;
}

export interface StatsSoFar {
  /** Share of tracked time named, 0 to 100. */
  namedPct: number;
  /** Every player named in the film, the most clips, throws and catches first. */
  players: PlayerSoFar[];
}

export function statsSoFar(input: {
  /** Names on tracks the coach can name (hidden ones left out), file time. */
  labels: readonly TrackLabel[];
  throws: readonly Throw[];
  /** The film's clips, YouTube time. */
  clips: readonly { startSec: number; endSec: number }[];
  /** YouTube time of file time 0. */
  offsetSec: number;
  namedSec: number;
  trackedSec: number;
}): StatsSoFar {
  const { labels, throws, clips, offsetSec } = input;
  const by = new Map<string, PlayerSoFar>();
  const of = (playerId: string) => {
    let p = by.get(playerId);
    if (!p) by.set(playerId, (p = { playerId, clips: 0, throws: 0, catches: 0 }));
    return p;
  };
  for (const l of labels) of(l.playerId);
  for (const c of clips) {
    const from = c.startSec - offsetSec;
    const to = c.endSec - offsetSec;
    const inClip = new Set(labels.filter((l) => l.startT < to && from < l.endT).map((l) => l.playerId));
    for (const p of inClip) of(p).clips++;
  }
  for (const t of throws) {
    if (t.thrower.playerId) of(t.thrower.playerId).throws++;
    if (t.receiver.playerId && !t.incomplete) of(t.receiver.playerId).catches++;
  }
  const total = (p: PlayerSoFar) => p.clips + p.throws + p.catches;
  return {
    namedPct: input.trackedSec > 0 ? (100 * input.namedSec) / input.trackedSec : 0,
    players: [...by.values()].sort((a, b) => total(b) - total(a) || a.playerId.localeCompare(b.playerId)),
  };
}
