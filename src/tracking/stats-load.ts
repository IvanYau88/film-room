import type { Clip } from "@/lib/types";
import { notToName, visibleLabels } from "./hidden";
import type { TrackSpan, TrackLabel } from "./labels";
import { namingProgress } from "./progress";
import type { TrackingDiscFlight } from "./schema";
import { statsSoFar, type StatsSoFar } from "./stats-so-far";
import { resolveThrows } from "./throws";
import type { TrackingRunInfo } from "./types";

/** What the numbers from the names so far are read from (the repository). */
export interface StatsSoFarStore {
  getTrackingRun(filmId: string): Promise<TrackingRunInfo | null>;
  getTrackSpans(runId: string): Promise<TrackSpan[]>;
  listTrackLabels(runId: string): Promise<TrackLabel[]>;
  getDiscFlights(runId: string): Promise<{
    flights: TrackingDiscFlight[];
    picks: Record<string, number | { playerId: string }>;
    receiverPicks: Record<string, string | null>;
  }>;
  listFilmClips(filmId: string): Promise<Clip[]>;
}

/** A film's per-player numbers from the names so far (`stats-so-far.ts`), or null when it has no tracking. */
export async function loadStatsSoFar(store: StatsSoFarStore, filmId: string): Promise<StatsSoFar | null> {
  const run = await store.getTrackingRun(filmId);
  if (!run) return null;
  const [tracks, labels, disc, clips] = await Promise.all([
    store.getTrackSpans(run.id),
    store.listTrackLabels(run.id),
    store.getDiscFlights(run.id),
    store.listFilmClips(filmId),
  ]);
  // The same share as the naming progress panel's.
  const progress = namingProgress(tracks, labels, notToName(run), run.sceneCuts, run.trackedSpan);
  return statsSoFar({
    labels: visibleLabels(labels, run.hiddenTracks),
    throws: resolveThrows(disc.flights, run.youtubeOffsetSec, labels, disc.picks, run.hiddenTracks, disc.receiverPicks),
    clips,
    offsetSec: run.youtubeOffsetSec,
    namedSec: progress.namedSec,
    trackedSec: progress.trackedSec,
  });
}
