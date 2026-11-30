import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { notToName } from "@/tracking/hidden";
import { requireCoach } from "@/tracking/server";
import { HttpError, route, type Ctx } from "../../../../_lib";

/**
 * Everything the naming replay reads (`replay.ts`), as one JSON file: track ends, the coach's names and
 * "Not them" answers, cuts, hidden tracks and the frame size. For tuning the link model offline. Coach-only;
 * player ids only, no player names.
 */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const [tracks, labels, rejected, nameChecks] = await Promise.all([
    repo.getTrackEnds(run.id),
    repo.listTrackLabels(run.id),
    repo.listTrackRejections(run.id),
    repo.getNameChecks(run.id),
  ]);
  return NextResponse.json({
    filmId: id,
    width: run.width,
    height: run.height,
    sceneCuts: run.sceneCuts,
    appearanceMethod: run.appearanceMethod,
    hidden: notToName(run),
    tracks,
    labels,
    rejected: [...rejected].map(([playerId, ids]) => ({ playerId, trackIds: [...ids] })),
    // Names the coach confirmed in Check names: training counts them more (`tracker reid-train`).
    nameChecks,
  });
});
