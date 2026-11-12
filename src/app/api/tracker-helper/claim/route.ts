import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { requireHelper } from "@/tracking/server";
import { route } from "../../_lib";

/**
 * The tracking helper asks for work (and so shows the coach it is running): it gets the oldest queued
 * request, or one a helper stopped working on, as `{ request: { id, claim, filmId, youtubeId, hasRun } }`,
 * or `{ request: null }`. The `claim` goes back as `X-Helper-Claim` on every call about the request; `hasRun`
 * says the film already has a run, which stays as it is unless the request delivers.
 */
export const POST = route(async (req: Request) => {
  await requireHelper(req);
  const repo = await getRepo();
  return NextResponse.json({ request: await repo.claimTrackingRequest() });
});
