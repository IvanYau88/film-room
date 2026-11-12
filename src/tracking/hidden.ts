import type { TrackEnds, TrackLabel } from "./labels";

/**
 * Tracks the coach marked "Not a player". Every reader of a run's tracks drops them through these, so a
 * hidden track is gone from the overlay, name suggestions, throws and Follow alike.
 */
export const hiddenSet = (hidden: readonly number[]): ReadonlySet<number> => new Set(hidden);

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
