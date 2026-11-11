import { NextResponse } from "next/server";
import { z } from "zod";
import { getRepo } from "@/db";
import { MAX_REQUEST_TEXT } from "@/tracking/requests";
import { helperClaim, lostRequest, requireHelper } from "@/tracking/server";
import { HELPER_STAGES } from "@/tracking/types";
import { isUuid, parseBody, route, type Ctx } from "../../../../_lib";

const reportSchema = z.object({
  stage: z.enum(HELPER_STAGES),
  progress: z.number().min(0).max(1).nullable(),
  message: z.string().max(MAX_REQUEST_TEXT).nullable().optional(),
});

/** The helper's progress and heartbeat. 409 tells it to stop: the coach cancelled, or it lost the request. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  await requireHelper(req);
  const claim = helperClaim(req);
  const { id } = await params;
  if (!isUuid(id)) throw lostRequest();
  const { stage, progress, message } = await parseBody(req, reportSchema);
  if (!(await (await getRepo()).reportTrackingRequest(id, claim, { stage, progress, message: message ?? null }))) {
    throw lostRequest();
  }
  return NextResponse.json({ ok: true });
});
