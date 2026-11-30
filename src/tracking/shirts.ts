import type { TrackEnds, TrackLabel } from "./labels";

/** A name given to a track whose shirt reads as the other team's: a swap, or a mistake. File time. */
export interface WrongShirt {
  playerId: string;
  trackId: number;
  startT: number;
  endT: number;
  /** The name covers the track from its start, or to its end (for clearing just that stretch). */
  fromTrackStart: boolean;
  toTrackEnd: boolean;
}

/** Named tracks with a known shirt needed before the check means anything. */
export const MIN_NAMED_SHIRTS = 10;
/** The named team's shirt must be this share of its named tracks: a team in jerseys, not practice clothes. */
export const MIN_TEAM_SHARE = 0.8;

/**
 * In a game, everyone the coach names is on one team and wears its shirt, so a name on a track whose shirt
 * reads as the other group ("A" lighter, "B" darker, from the tracker) is probably wrong. Only when the
 * named tracks mostly share one shirt (at least `MIN_TEAM_SHARE` of `MIN_NAMED_SHIRTS` or more); at a
 * practice in mixed clothes there is no team shirt and nothing is listed. Hidden tracks are skipped.
 */
export function wrongShirts(
  tracks: readonly TrackEnds[],
  labels: readonly TrackLabel[],
  hidden: ReadonlySet<number> = new Set(),
): { teamShirt: "A" | "B" | null; flagged: WrongShirt[] } {
  const byId = new Map(tracks.map((t) => [t.trackId, t]));
  const shirt = (id: number) => {
    const team = byId.get(id)?.team;
    return team === "A" || team === "B" ? team : null;
  };
  const named = [...new Set(labels.filter((l) => !hidden.has(l.trackId)).map((l) => l.trackId))];
  const counts = { A: 0, B: 0 };
  for (const id of named) {
    const s = shirt(id);
    if (s) counts[s]++;
  }
  const total = counts.A + counts.B;
  const teamShirt = counts.A >= counts.B ? "A" : "B";
  if (total < MIN_NAMED_SHIRTS || counts[teamShirt] < MIN_TEAM_SHARE * total) return { teamShirt: null, flagged: [] };
  const flagged = labels
    .filter((l) => !hidden.has(l.trackId) && shirt(l.trackId) !== null && shirt(l.trackId) !== teamShirt)
    .map((l) => {
      const t = byId.get(l.trackId)!;
      return {
        playerId: l.playerId,
        trackId: l.trackId,
        startT: l.startT,
        endT: l.endT,
        fromTrackStart: l.startT <= t.firstT + 1e-6,
        toTrackEnd: l.endT >= t.lastT - 1e-6,
      };
    })
    .sort((a, b) => a.startT - b.startT);
  return { teamShirt, flagged };
}
