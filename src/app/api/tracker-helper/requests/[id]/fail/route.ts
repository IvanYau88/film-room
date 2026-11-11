import { NextResponse } from "next/server";
import { z } from "zod";
import { getRepo } from "@/db";
import { MAX_REQUEST_TEXT } from "@/tracking/requests";
import { helperClaim, lostRequest, requireHelper } from "@/tracking/server";
import { isUuid, parseBody, route, type Ctx } from "../../../../_lib";

const failSchema = z.object({ reason: z.string().trim().min(1).max(MAX_REQUEST_TEXT) });

/** The helper gives up, with the reason the coach will read. The film's tracking is left as it was. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  await requireHelper(req);
  const claim = helperClaim(req);
  const { id } = await params;
  if (!isUuid(id)) throw lostRequest();
  const { reason } = await parseBody(req, failSchema);
  if (!(await (await getRepo()).failTrackingRequest(id, claim, reason))) throw lostRequest();
  return NextResponse.json({ ok: true });
});
