import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { loadInPlay } from "@/tracking/field-load";
import { notToName, visibleLabels, visibleTracks } from "@/tracking/hidden";
import { linkParamsFor } from "@/tracking/links";
import { buildOverlayFrames, packOverlayFrames } from "@/tracking/overlay";
import { requireCoach, trackedRun } from "@/tracking/server";
import { cachedSuggestions } from "@/tracking/suggest-cache";
import { route, type Ctx, secondsWindow } from "../../../../_lib";
import { rejectionsWithLines } from "@/tracking/stat-log-load";

/** Longest window one request may ask for, in seconds. */
const MAX_WINDOW_SEC = 30;

/** Tracked boxes between ?from and ?to (YouTube seconds), with labels and suggested names; ?outlines=1 adds each person's outline. */
export const GET = route(async (req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const { from, to } = secondsWindow(req, MAX_WINDOW_SEC);
  const url = new URL(req.url);
  const repo = await getRepo();
  const run = await trackedRun(repo, id);
  const offset = run.youtubeOffsetSec;
  const outlines = url.searchParams.get("outlines") === "1";
  const [frames, labels, tracks, coachRejected] = await Promise.all([
    outlines ? repo.outlinedFrames(run.id, from - offset, to - offset) : repo.trackingFrames(run.id, from - offset, to - offset),
    repo.listTrackLabels(run.id),
    repo.getTrackEnds(run.id),
    repo.listTrackRejections(run.id),
  ]);
  const rejected = await rejectionsWithLines(repo, id, run, tracks, coachRejected);
  const hidden = run.hiddenTracks;
  // Opponents stay on the overlay but are never offered a name.
  const unnamed = notToName(run);
  const named = visibleLabels(labels, unnamed);
  const suggestions = cachedSuggestions({
    runId: run.id,
    tracks: visibleTracks(tracks, unnamed),
    labels: named,
    hidden: unnamed,
    rejected,
    sceneCuts: run.sceneCuts,
    aspect: run.width / run.height,
    params: linkParamsFor(run.appearanceMethod, run.appearanceLinks),
  });
  // ?all=1 keeps people the coach or the tracker hid (bench, sideline): for checking frames, every person counts.
  const all = url.searchParams.get("all") === "1";
  // Who is on the field at each moment, where the field is mapped: the overlay leaves the sideline out.
  const inPlay = all ? null : await loadInPlay(repo, run, from - offset, to - offset, new Set(named.map((l) => l.trackId)));
  return NextResponse.json(
    packOverlayFrames(
      buildOverlayFrames(frames, offset, visibleLabels(labels, hidden), suggestions, tracks, all ? [] : hidden, run.opponentTracks, inPlay ?? undefined),
      outlines,
    ),
  );
});
