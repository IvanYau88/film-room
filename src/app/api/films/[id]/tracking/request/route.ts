import { NextResponse } from "next/server";
import { z } from "zod";
import { getRepo } from "@/db";
import { RequestBusyError } from "@/db/repo";
import { requireCoach } from "@/tracking/server";
import type { TrackingRequestState } from "@/tracking/types";
import { HttpError, isUuid, parseBody, route, type Ctx } from "../../../../_lib";

async function filmRepo(id: string) {
  const repo = await getRepo();
  if (!isUuid(id) || !(await repo.getFilm(id))) throw new HttpError(404, "Film not found");
  return repo;
}

const queueBody = z.object({ includeThrows: z.boolean().default(false) }).strict();

/** The optional JSON body of a queue call: `{ includeThrows }`. No body means players only. */
async function readQueueBody(req: Request): Promise<z.infer<typeof queueBody>> {
  if ((await req.clone().text()).trim() === "") return queueBody.parse({});
  return parseBody(req, queueBody);
}

/** The film's latest "Track this film" request and whether the helper is running; the review screen polls it. */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const repo = await filmRepo(id);
  const state: TrackingRequestState = {
    request: await repo.getTrackingRequest(id),
    helperOnline: await repo.helperOnline(),
  };
  return NextResponse.json(state);
});

/**
 * Track this film: queue a request for the tracking helper on the coach's PC (README "Player tracking").
 * `includeThrows` (default false) has the helper track the disc too. Asking again while a request is active returns that one. The film's current tracking, if it has any,
 * is replaced only when a new result is delivered.
 */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const config = await requireCoach();
  if (!config.helperToken) {
    throw new HttpError(503, config.helperProblem ?? "Set TRACKER_HELPER_TOKEN on the server to track films from here");
  }
  const { id } = await params;
  const repo = await filmRepo(id);
  const { includeThrows } = await readQueueBody(req);
  let queued;
  try {
    queued = await repo.queueTrackingRequest(id, includeThrows);
  } catch (e) {
    if (e instanceof RequestBusyError) throw new HttpError(409, e.message);
    throw e;
  }
  const { request, created } = queued;
  const state: TrackingRequestState = { request, helperOnline: await repo.helperOnline() };
  return NextResponse.json(state, { status: created ? 201 : 200 });
});

/** Cancel the film's active request. The helper stops at its next report; the film's tracking is untouched. */
export const DELETE = route(async (_req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const repo = await filmRepo(id);
  const request = await repo.cancelTrackingRequest(id);
  if (!request) throw new HttpError(409, "This film has no request to cancel");
  return NextResponse.json({ request, helperOnline: await repo.helperOnline() } satisfies TrackingRequestState);
});
