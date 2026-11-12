import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { helperClaim, lostRequest, requireHelper } from "@/tracking/server";
import { stageHeader } from "@/tracking/staging";
import { isUuid, route, type Ctx } from "../../../../_lib";

/**
 * Start delivering the result of a request: the body is the job's header.json, as in the coach's browser
 * upload (`/api/films/[id]/tracking/uploads`), and the chunks and the finish follow the same way. The request
 * moves to "uploading". Nothing changes the film's tracking until the finish passes the same checks.
 */
export const POST = route(async (req: Request, { params }: Ctx) => {
  await requireHelper(req);
  const claim = helperClaim(req);
  const { id } = await params;
  if (!isUuid(id)) throw lostRequest();
  const repo = await getRepo();
  const filmId = await repo.reportTrackingRequest(id, claim, { stage: "uploading", progress: 0, message: null });
  if (!filmId) throw lostRequest();
  return NextResponse.json(await stageHeader(repo, filmId, req), { status: 201 });
});
