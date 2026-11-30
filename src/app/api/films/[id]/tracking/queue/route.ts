import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { notToName, visibleLabels, visibleTracks } from "@/tracking/hidden";
import { linkParamsFor } from "@/tracking/links";
import { oddNames } from "@/tracking/odd-names";
import { namingQueue } from "@/tracking/queue";
import { requireCoach } from "@/tracking/server";
import { cachedSuggestions } from "@/tracking/suggest-cache";
import { HttpError, route, type Ctx } from "../../../../_lib";

/** Most skipped tracks one request may pass (?skip=). */
const MAX_SKIP = 500;

const ids = (v: string | null) => (v ? v.split(",").filter(Boolean).map(Number) : []);

/**
 * "Name players" (`queue.ts`): names to check, then unnamed tracks, in YouTube time. ?after=<track> puts the
 * continuations of the track just named first; ?skip=1,2 leaves out tracks skipped in this sitting.
 */
export const GET = route(async (req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const url = new URL(req.url);
  const afterParam = url.searchParams.get("after");
  const after = afterParam === null ? undefined : Number(afterParam);
  const skip = ids(url.searchParams.get("skip"));
  if ((after !== undefined && !Number.isInteger(after)) || skip.length > MAX_SKIP || !skip.every(Number.isInteger)) {
    throw new HttpError(400, "after and skip must be track ids");
  }
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const [tracks, labels, rejected, confirmed] = await Promise.all([
    repo.getTrackEnds(run.id),
    repo.listTrackLabels(run.id),
    repo.listTrackRejections(run.id),
    repo.getNameChecks(run.id),
  ]);
  const hidden = notToName(run);
  const unnamed = new Set(hidden);
  const named = visibleLabels(labels, hidden);
  const suggestions = cachedSuggestions({
    runId: run.id,
    tracks: visibleTracks(tracks, hidden),
    labels: named,
    hidden,
    rejected,
    sceneCuts: run.sceneCuts,
    aspect: run.width / run.height,
    params: linkParamsFor(run.appearanceMethod),
  });
  const queue = namingQueue({
    tracks,
    labels: named,
    notToName: unnamed,
    suggestions,
    odd: oddNames(tracks, labels, unnamed, confirmed),
    after,
    skip: new Set(skip),
  });
  const offset = run.youtubeOffsetSec;
  return NextResponse.json({
    ...queue,
    items: queue.items.map((item) =>
      item.kind === "check"
        ? { ...item, startT: item.startT + offset, endT: item.endT + offset, odd: { ...item.odd, startT: item.odd.startT + offset, endT: item.odd.endT + offset } }
        : { ...item, startT: item.startT + offset, endT: item.endT + offset },
    ),
  });
});
