import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { loadOffField } from "@/tracking/field-load";
import { notToName } from "@/tracking/hidden";
import { requireAdmin } from "@/tracking/server";
import { filmPoints } from "@/tracking/stat-log";
import { HttpError, route, type Ctx } from "../../../../_lib";

/**
 * Everything the naming replay (`replay.ts`) and the naming check (`check.ts`) read, as one JSON file: track
 * ends, the coach's names and "Not them" answers, cuts, hidden and opponent tracks, jersey number reads and the
 * frame size. For tuning the link model offline. Coach-only;
 * player ids only, no player names.
 */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const [tracks, labels, rejected, nameChecks, jerseyVotes, offField, statLog] = await Promise.all([
    repo.getTrackEnds(run.id),
    repo.listTrackLabels(run.id),
    repo.listTrackRejections(run.id),
    repo.getNameChecks(run.id),
    repo.getJerseyVotes(run.id),
    loadOffField(repo, run),
    repo.getStatLog(id),
  ]);
  return NextResponse.json({
    filmId: id,
    width: run.width,
    height: run.height,
    sceneCuts: run.sceneCuts,
    appearanceMethod: run.appearanceMethod,
    // The look model's own link numbers, when it carries them (`linkParamsFor`).
    appearanceLinks: run.appearanceLinks ?? null,
    hidden: notToName(run),
    // Which of those are the other team (the rest are not players), for the naming check's opponent guess.
    opponentTracks: run.opponentTracks,
    // Number reads added after import (PUT .../tracking/numbers), {trackId: {number: reads}}.
    jerseyVotes,
    // Tracks judged off the field from the field mapping (the bench, the sideline), which sets leave out.
    offField: [...offField],
    tracks,
    labels,
    rejected: [...rejected].map(([playerId, ids]) => ({ playerId, trackIds: [...ids] })),
    // Names the coach confirmed in Check names: training counts them more (`tracker reid-train`).
    nameChecks,
    // The stat log's points with their lines as player ids (YouTube time, so with the offset), for --lines log.
    youtubeOffsetSec: run.youtubeOffsetSec,
    statLines: statLog ? filmPoints(statLog).map((p) => ({ startSec: p.startSec, endSec: p.endSec, line: [...p.line], partial: p.partial })) : null,
  });
});
