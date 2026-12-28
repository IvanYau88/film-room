import type { TrackEnds, TrackLabel } from "./labels";
import type { HiddenTrack } from "./types";

/**
 * Tracks the coach marked "Not a player". Every reader of a run's tracks drops them through these, so a
 * hidden track is gone from the overlay, name suggestions, throws and Follow alike.
 */
export const hiddenSet = (hidden: readonly number[]): ReadonlySet<number> => new Set(hidden);

/** Why a track is in the Show hidden list, in the coach's words. */
export function hiddenReasonText(reason: HiddenTrack["reason"]): string {
  switch (reason) {
    case "coach":
      return "Marked Not a player";
    case "ground":
      return "Off the field: on much darker ground";
    case "line":
      return "Off the field: past the sideline";
    case "stray":
      return "Off the field: tiny and far from the players";
    case "crowd":
      return "Off the field: small, seated or far from the others";
  }
}

export function visibleLabels(labels: TrackLabel[], hidden: readonly number[]): TrackLabel[] {
  if (hidden.length === 0) return labels;
  const set = hiddenSet(hidden);
  return labels.filter((l) => !set.has(l.trackId));
}

export function visibleTracks(tracks: TrackEnds[], hidden: readonly number[]): TrackEnds[] {
  if (hidden.length === 0) return tracks;
  const set = hiddenSet(hidden);
  return tracks.filter((t) => !set.has(t.trackId));
}

/**
 * Tracks that are never offered a name: hidden ones and ones marked as the other team. Naming readers
 * (suggestions, "Likely", "Find all", progress) skip these; the overlay and field numbers still show opponents.
 */
export function notToName(run: { hiddenTracks: readonly number[]; opponentTracks: readonly number[] }): number[] {
  if (run.opponentTracks.length === 0) return [...run.hiddenTracks];
  return [...new Set([...run.hiddenTracks, ...run.opponentTracks])].sort((a, b) => a - b);
}
