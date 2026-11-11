import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { helperClaim, lostRequest, requireHelper } from "@/tracking/server";
import { stageChunk } from "@/tracking/staging";
import { isUuid, route, type Ctx } from "../../../../../../../_lib";

/** One chunk of a delivery, as the worker wrote it (`chunks/NNNN.json.gz`); it is checked when the delivery finishes. */
export const PUT = route(async (req: Request, { params }: Ctx<"id" | "uploadId" | "index">) => {
  await requireHelper(req);
  const claim = helperClaim(req);
  const { id, uploadId, index } = await params;
  if (!isUuid(id)) throw lostRequest();
  const repo = await getRepo();
  const filmId = await repo.touchTrackingRequest(id, claim);
  if (!filmId) throw lostRequest();
  await stageChunk(repo, filmId, uploadId, index, req);
  return new NextResponse(null, { status: 204 });
});
