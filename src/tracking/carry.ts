import type { TrackEnds } from "./labels";

/**
 * Putting the same tracking result into a film again (a re-tagged copy of the result, for instance) must not
 * cost the coach their work. These decide whether a delivery is the same tracking as the film's run, and which
 * tracks stay hidden.
 */

interface RunTracks {
  jobId: string;
  tracks: TrackEnds[];
}

const sameBox = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * True when `next` is the very tracking `old` came from: the same job, with every track the same person in the same
 * place (id, first and last time and box). Names, hidden marks and the like point at track ids, so they only carry
 * over when those ids still mean what they did.
 */
export function sameTracking(old: RunTracks, next: RunTracks): boolean {
  if (old.jobId !== next.jobId || old.tracks.length !== next.tracks.length) return false;
  const byId = new Map(old.tracks.map((t) => [t.trackId, t]));
  return next.tracks.every((t) => {
    const o = byId.get(t.trackId);
    return !!o && o.firstT === t.firstT && o.lastT === t.lastT && sameBox(o.firstBox, t.firstBox) && sameBox(o.lastBox, t.lastBox);
  });
}

/**
 * Hidden tracks after the same tracking is delivered again. A coach's own marks stay. A suggestion of the old
 * result (a track it tagged as off the field) follows the new result: hidden while still tagged, shown once the
 * tracker no longer tags it. A track the new result tags is hidden too unless the old result already tagged it,
 * where the coach has seen the suggestion and a track that is visible now was restored on purpose.
 */
export function carriedHidden(oldHidden: readonly number[], oldTracks: readonly TrackEnds[], newlyHidden: readonly number[]): number[] {
  const wasTagged = new Set(oldTracks.filter((t) => t.offField).map((t) => t.trackId));
  const isTagged = new Set(newlyHidden);
  const ids = new Set(oldHidden.filter((id) => !wasTagged.has(id) || isTagged.has(id)));
  for (const id of newlyHidden) if (!wasTagged.has(id)) ids.add(id);
  return [...ids].sort((a, b) => a - b);
}
