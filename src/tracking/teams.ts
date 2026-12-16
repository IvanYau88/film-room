import type { Team } from "./field-metrics";
import type { TrackEnds, TrackLabel } from "./labels";

/**
 * Each track's team for the field numbers. Without opponent marks it is the tracker's shirt-colour estimate.
 * Once the coach marks the other team, the marks decide: named tracks are our team and marked tracks theirs,
 * and the rest keep the colour estimate, with our team being the colour most of our named tracks have.
 */
export function trackTeams(
  tracks: readonly TrackEnds[],
  labels: readonly TrackLabel[],
  opponents: readonly number[],
): Map<number, Team | null> {
  const colour = (t: TrackEnds): Team | null => (t.team === "A" || t.team === "B" ? t.team : null);
  const teams = new Map<number, Team | null>(tracks.map((t) => [t.trackId, colour(t)]));
  if (opponents.length === 0) return teams;
  const named = new Set(labels.map((l) => l.trackId));
  const marked = new Set(opponents);
  let a = 0;
  let b = 0;
  for (const t of tracks) {
    if (!named.has(t.trackId) || marked.has(t.trackId)) continue;
    if (t.team === "A") a++;
    else if (t.team === "B") b++;
  }
  const ours: Team = b > a ? "B" : "A";
  const theirs: Team = ours === "A" ? "B" : "A";
  for (const t of tracks) {
    if (marked.has(t.trackId)) teams.set(t.trackId, theirs);
    else if (named.has(t.trackId)) teams.set(t.trackId, ours);
  }
  return teams;
}

/**
 * The teams to keep seven a side with (`inPlayByFrame`), only once the coach has marked the other team: at a
 * practice in mixed clothes one shirt group can hold most of both sides, and half of them would be dropped.
 */
export function sides(teams: ReadonlyMap<number, Team | null>, opponents: readonly number[]): ReadonlyMap<number, Team | null> | undefined {
  return opponents.length ? teams : undefined;
}
