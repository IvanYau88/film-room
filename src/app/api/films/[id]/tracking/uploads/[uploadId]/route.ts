import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { prepareRun, TrackingImportError, uploadSource } from "@/tracking/import";
import { TrackingSchemaError } from "@/tracking/schema";
import { requireCoach } from "@/tracking/server";
import { HttpError, isUuid, route, type Ctx } from "../../../../../_lib";

// Finishing checks every chunk of a long game, as importing from the tracker does.
export const maxDuration = 300;

async function params(ctx: Ctx<"id" | "uploadId">) {
  await requireCoach();
  const { id, uploadId } = await ctx.params;
  if (!isUuid(id) || !isUuid(uploadId)) throw new HttpError(404, "Not found");
  return { id, uploadId, repo: await getRepo() };
}

/**
 * Finish an upload: check the whole run exactly as an import from the tracker is checked, then replace
 * the film's tracking with it. A missing or broken chunk fails here and the film keeps its run.
 */
export const POST = route(async (_req: Request, ctx: Ctx<"id" | "uploadId">) => {
  const { id, uploadId, repo } = await params(ctx);
  const header = await repo.getTrackingUploadHeader(id, uploadId);
  if (!header)
    throw new HttpError(404, "This upload is gone (a newer upload replaced it, or it expired). Upload the folder again.");
  let run;
  try {
    run = await prepareRun(uploadSource(header, (index) => repo.getTrackingUploadChunk(uploadId, index)));
  } catch (error) {
    if (error instanceof TrackingImportError || error instanceof TrackingSchemaError) throw new HttpError(422, error.message);
    throw error;
  }
  const saved = await repo.saveTrackingRun(id, run);
  await repo.deleteTrackingUpload(id, uploadId);
  return NextResponse.json({ run: saved, labels: [] }, { status: 201 });
});

/** Discard an unfinished upload (the coach cancelled, or a part failed). */
export const DELETE = route(async (_req: Request, ctx: Ctx<"id" | "uploadId">) => {
  const { id, uploadId, repo } = await params(ctx);
  await repo.deleteTrackingUpload(id, uploadId);
  return new NextResponse(null, { status: 204 });
});
