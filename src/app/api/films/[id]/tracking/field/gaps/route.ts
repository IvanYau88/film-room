import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { carryAnchors } from "@/tracking/field";
import { fieldGaps } from "@/tracking/field-gaps";
import { requireCoach } from "@/tracking/server";
import { HttpError, route, type Ctx } from "../../../../../_lib";

/**
 * The stretches of the film that no accepted anchor reaches (YouTube seconds), so the coach knows where to
 * anchor next, and the share of frames that are mapped. Proposed anchors map nothing until accepted; a gap
 * says when one waits inside it.
 */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const [all, frames] = await Promise.all([
    repo.listFieldAnchors(run.id),
    repo.trackingFrames(run.id, 0, Number.MAX_SAFE_INTEGER),
  ]);
  const anchors = all.filter((a) => !a.proposed);
  const mappings = carryAnchors(frames, anchors, { sceneCuts: run.sceneCuts, assumeStill: !run.cameraMotion });
  const { gaps, mappedShare } = fieldGaps(
    frames,
    mappings,
    run.sceneCuts,
    all.filter((a) => a.proposed).map((a) => a.t),
  );
  const yt = (t: number) => t + run.youtubeOffsetSec;
  return NextResponse.json({
    mappedShare,
    gaps: gaps.map((g) => ({ start: yt(g.start), end: yt(g.end), proposed: g.proposed })),
  });
});
