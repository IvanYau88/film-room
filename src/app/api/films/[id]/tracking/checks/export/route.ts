import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { trainingLabels } from "@/tracking/detector-checks";
import { requireCoach } from "@/tracking/server";
import { HttpError, route, type Ctx } from "../../../../../_lib";

/**
 * The checked frames as a labels file for `tracker finetune`, on the tracked video's clock (the current run's
 * sync offset taken off), as a download.
 */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const repo = await getRepo();
  const film = await repo.getFilm(id);
  if (!film) throw new HttpError(404, "Film not found");
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const checks = await repo.listDetectorChecks(id);
  if (!checks.length) throw new HttpError(404, "No checked frames yet");
  const labels = trainingLabels(
    film.youtubeId,
    { width: run.width, height: run.height, durationSec: film.durationSec ?? null },
    checks,
    run.youtubeOffsetSec,
    run.sceneCuts,
  );
  return new NextResponse(JSON.stringify(labels), {
    headers: {
      "Content-Type": "application/json",
      "Content-Disposition": `attachment; filename="detector-labels-${film.youtubeId}.json"`,
    },
  });
});
