import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { helperClaim, lostRequest, requireHelper } from "@/tracking/server";
import { checkStagedRun } from "@/tracking/staging";
import { HttpError, isUuid, route, type Ctx } from "../../../../../_lib";

// Finishing checks every chunk of a long game, as importing from the tracker does.
export const maxDuration = 300;

async function holder(req: Request, ctx: Ctx<"id" | "uploadId">) {
  await requireHelper(req);
  const claim = helperClaim(req);
  const { id, uploadId } = await ctx.params;
  if (!isUuid(id)) throw lostRequest();
  if (!isUuid(uploadId)) throw new HttpError(404, "Not found");
  const repo = await getRepo();
  return { id, claim, uploadId, repo, filmId: await repo.touchTrackingRequest(id, claim) };
}

/**
 * Finish delivering: check the whole run exactly as any import is checked, then replace the film's tracking
 * with it and mark the request ready, in one step. The tracked file is the film's own YouTube copy, so the
 * sync offset is 0. A broken result is a 422 and the film keeps its run; a request cancelled meanwhile is a
 * 409 and saves nothing.
 */
export const POST = route(async (req: Request, ctx: Ctx<"id" | "uploadId">) => {
  const { id, claim, uploadId, repo, filmId } = await holder(req, ctx);
  if (!filmId) throw lostRequest();
  const run = await checkStagedRun(repo, filmId, uploadId);
  const saved = await repo.finishTrackingRequest(id, claim, { ...run, youtubeOffsetSec: 0 });
  if (!saved) throw lostRequest();
  await repo.deleteTrackingUpload(filmId, uploadId);
  return NextResponse.json({ trackCount: saved.trackCount }, { status: 201 });
});

/** Discard a started delivery (the helper stopped). */
export const DELETE = route(async (req: Request, ctx: Ctx<"id" | "uploadId">) => {
  const { uploadId, repo, filmId } = await holder(req, ctx);
  if (filmId) await repo.deleteTrackingUpload(filmId, uploadId);
  return new NextResponse(null, { status: 204 });
});
