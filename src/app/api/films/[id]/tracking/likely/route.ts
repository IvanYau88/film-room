import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { notToName, visibleLabels, visibleTracks } from "@/tracking/hidden";
import { linkParamsFor, shortlist } from "@/tracking/links";
import { requireCoach } from "@/tracking/server";
import { cachedLinks } from "@/tracking/suggest-cache";
import { HttpError, route, type Ctx } from "../../../../_lib";

/**
 * The three named players most likely to be track ?track, best first, for the "Who is this?" picker
 * (`shortlist` in `links.ts`): a guess to choose from, never applied.
 */
export const GET = route(async (req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const trackId = Number(new URL(req.url).searchParams.get("track"));
  if (!Number.isInteger(trackId)) throw new HttpError(400, "track must be a track id");
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const [labels, tracks, rejected] = await Promise.all([
    repo.listTrackLabels(run.id),
    repo.getTrackEnds(run.id),
    repo.listTrackRejections(run.id),
  ]);
  const hidden = notToName(run);
  const { ctx } = cachedLinks({
    runId: run.id,
    tracks: visibleTracks(tracks, hidden),
    labels: visibleLabels(labels, hidden),
    hidden,
    rejected,
    sceneCuts: run.sceneCuts,
    aspect: run.width / run.height,
    params: linkParamsFor(run.appearanceMethod),
  });
  const track = ctx.byId.get(trackId);
  return NextResponse.json({ players: track ? shortlist(ctx, track) : [] });
});
