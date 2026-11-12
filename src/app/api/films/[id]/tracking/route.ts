import { NextResponse } from "next/server";
import { z } from "zod";
import { getRepo } from "@/db";
import { prepareRun, TrackingImportError, trackerJobSource } from "@/tracking/import";
import { TrackingSchemaError } from "@/tracking/schema";
import { requireCoach } from "@/tracking/server";
import { isRequestActive } from "@/tracking/types";
import { HttpError, parseBody, route, type Ctx } from "../../../_lib";

// Importing a long game reads a few hundred chunks from the tracker.
export const maxDuration = 300;

async function filmOr404(id: string) {
  const repo = await getRepo();
  if (!(await repo.getFilm(id))) throw new HttpError(404, "Film not found");
  return repo;
}

export const GET = route(async (_req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const repo = await filmOr404(id);
  const run = await repo.getTrackingRun(id);
  return NextResponse.json({ run, labels: run ? await repo.listTrackLabels(run.id) : [] });
});

const importSchema = z.object({ jobId: z.string().trim().min(1).max(64) });

/** Import a finished job from the tracker service (TRACKER_URL, TRACKER_API_TOKEN), replacing any run. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const config = await requireCoach();
  const { id } = await params;
  const { jobId } = await parseBody(req, importSchema);
  if (!config.trackerUrl || !config.trackerToken) {
    throw new HttpError(503, "Set TRACKER_URL and TRACKER_API_TOKEN on the server to import from the tracker");
  }
  const repo = await filmOr404(id);
  try {
    const run = await prepareRun(trackerJobSource(config.trackerUrl, config.trackerToken, jobId));
    return NextResponse.json({ run: await repo.saveTrackingRun(id, run), labels: [] }, { status: 201 });
  } catch (error) {
    if (error instanceof TrackingImportError || error instanceof TrackingSchemaError) {
      throw new HttpError(422, error.message);
    }
    throw error;
  }
});

const patchSchema = z.object({ youtubeOffsetSec: z.number().min(-86_400).max(86_400) });

export const PATCH = route(async (req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const { youtubeOffsetSec } = await parseBody(req, patchSchema);
  const run = await (await filmOr404(id)).setTrackingOffset(id, youtubeOffsetSec);
  if (!run) throw new HttpError(404, "This film has no tracking");
  return NextResponse.json({ run });
});

/** Remove the film's run. Refused (409) while a "Track this film" request is queued or running: cancel it first. */
export const DELETE = route(async (_req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const repo = await filmOr404(id);
  const request = await repo.getTrackingRequest(id);
  if (request && isRequestActive(request.status)) {
    throw new HttpError(409, "The tracking helper is working on this film; cancel its request before removing the tracking");
  }
  await repo.deleteTrackingRun(id);
  return new NextResponse(null, { status: 204 });
});
