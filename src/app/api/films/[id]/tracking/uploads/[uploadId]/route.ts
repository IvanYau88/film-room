import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { requireCoach } from "@/tracking/server";
import { checkStagedRun } from "@/tracking/staging";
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
  const run = await checkStagedRun(repo, id, uploadId);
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
