import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { suggestLabels } from "@/tracking/links";
import { learnLooks } from "@/tracking/look-metric";
import { visibleLabels, visibleTracks } from "@/tracking/hidden";
import { buildOverlayFrames } from "@/tracking/overlay";
import { requireCoach } from "@/tracking/server";
import { HttpError, route, type Ctx } from "../../../../_lib";

/** Longest window one request may ask for, in seconds. */
const MAX_WINDOW_SEC = 30;

/** Tracked boxes between ?from and ?to (YouTube seconds), with labels and suggested names. */
export const GET = route(async (req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const url = new URL(req.url);
  const from = Number(url.searchParams.get("from"));
  const to = Number(url.searchParams.get("to"));
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from || to - from > MAX_WINDOW_SEC) {
    throw new HttpError(400, `from and to must be seconds, at most ${MAX_WINDOW_SEC} apart`);
  }
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const offset = run.youtubeOffsetSec;
  const [frames, labels, tracks, rejected] = await Promise.all([
    repo.trackingFrames(run.id, from - offset, to - offset),
    repo.listTrackLabels(run.id),
    repo.getTrackEnds(run.id),
    repo.listTrackRejections(run.id),
  ]);
  const hidden = run.hiddenTracks;
  const named = visibleLabels(labels, hidden);
  const learned = learnLooks(visibleTracks(tracks, hidden), named, run.sceneCuts);
  const suggestions = suggestLabels(learned.tracks, named, run.sceneCuts, run.width / run.height, learned.params, rejected);
  return NextResponse.json({ frames: buildOverlayFrames(frames, offset, visibleLabels(labels, hidden), suggestions, tracks, hidden) });
});
