import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { requireHelper } from "@/tracking/server";
import { route } from "../../_lib";

/**
 * The tracking helper asks for work (and so shows the coach it is running): it gets the oldest queued
 * request, or one a helper stopped working on, as `{ request: { id, claim, filmId, youtubeId } }`, or
 * `{ request: null }`. The `claim` goes back as `X-Helper-Claim` on every call about the request.
 */
export const POST = route(async (req: Request) => {
  requireHelper(req);
  const repo = await getRepo();
  await repo.noteHelperSeen();
  return NextResponse.json({ request: await repo.claimTrackingRequest() });
});
