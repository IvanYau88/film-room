import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { RequestBusyError } from "@/db/repo";
import { requireCoach } from "@/tracking/server";
import type { TrackingRequestState } from "@/tracking/types";
import { HttpError, route, type Ctx } from "../../../../../_lib";

/**
 * Fill in this film (README "Venue matching"): the tracking helper on the coach's PC takes the film's
 * accepted anchors, matches every other stretch of flight to them and sends back proposed anchors, which
 * the Field panel lists to check and accept. GET is the latest such request; POST queues one; DELETE cancels.
 */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const repo = await getRepo();
  const state: TrackingRequestState = { request: await repo.getTrackingRequest(id, "field"), helperOnline: await repo.helperOnline() };
  return NextResponse.json(state);
});

export const POST = route(async (_req: Request, { params }: Ctx) => {
  const config = await requireCoach();
  if (!config.helperToken) {
    throw new HttpError(503, config.helperProblem ?? "Set TRACKER_HELPER_TOKEN on the server to use the tracking helper");
  }
  const { id } = await params;
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const anchors = (await repo.listFieldAnchors(run.id)).filter((a) => !a.proposed);
  if (!anchors.length) throw new HttpError(422, "Anchor two or three frames first: the helper matches the rest of the film to them");
  try {
    const { request, created } = await repo.queueTrackingRequest(id, false, "field");
    const state: TrackingRequestState = { request, helperOnline: await repo.helperOnline() };
    return NextResponse.json(state, { status: created ? 201 : 200 });
  } catch (e) {
    if (e instanceof RequestBusyError) throw new HttpError(409, e.message);
    throw e;
  }
});

export const DELETE = route(async (_req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const repo = await getRepo();
  const request = await repo.cancelTrackingRequest(id, "field");
  if (!request) throw new HttpError(409, "Nothing to cancel");
  return NextResponse.json({ request, helperOnline: await repo.helperOnline() } satisfies TrackingRequestState);
});
