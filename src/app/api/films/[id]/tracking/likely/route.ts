import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { notToName, visibleLabels, visibleTracks } from "@/tracking/hidden";
import { linkParamsFor, shortlist } from "@/tracking/links";
import { requireAdmin } from "@/tracking/server";
import { cachedLinks } from "@/tracking/suggest-cache";
import { HttpError, route, type Ctx } from "../../../../_lib";
import { rejectionsWithLines } from "@/tracking/stat-log-load";

/** Most tracks one request may ask about (?tracks=): everyone on screen in a paused frame. */
const MAX_TRACKS = 40;

/**
 * The three named players most likely to be track ?track, best first, for the "Who is this?" picker
 * (`shortlist` in `links.ts`): a guess to choose from, never applied. ?tracks=1,2,3 asks for several at once
 * (`byTrack`), so the page can load them for everyone on screen when it pauses.
 */
export const GET = route(async (req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const url = new URL(req.url);
  const many = url.searchParams.get("tracks");
  const trackIds = many !== null ? many.split(",").filter(Boolean).map(Number) : [Number(url.searchParams.get("track"))];
  if (trackIds.length === 0 || trackIds.length > MAX_TRACKS || !trackIds.every(Number.isInteger)) {
    throw new HttpError(400, `track must be a track id, or tracks up to ${MAX_TRACKS} of them`);
  }
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const [labels, tracks, coachRejected] = await Promise.all([
    repo.listTrackLabels(run.id),
    repo.getTrackEnds(run.id),
    repo.listTrackRejections(run.id),
  ]);
  const rejected = await rejectionsWithLines(repo, id, run, tracks, coachRejected);
  const hidden = notToName(run);
  const { ctx } = cachedLinks({
    runId: run.id,
    tracks: visibleTracks(tracks, hidden),
    labels: visibleLabels(labels, hidden),
    hidden,
    rejected,
    sceneCuts: run.sceneCuts,
    aspect: run.width / run.height,
    params: linkParamsFor(run.appearanceMethod, run.appearanceLinks),
  });
  const players = (trackId: number) => {
    const track = ctx.byId.get(trackId);
    return track ? shortlist(ctx, track) : [];
  };
  if (many !== null) return NextResponse.json({ byTrack: Object.fromEntries(trackIds.map((t) => [t, players(t)])) });
  return NextResponse.json({ players: players(trackIds[0]!) });
});
