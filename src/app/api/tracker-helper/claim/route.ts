import { NextResponse } from "next/server";
import { z } from "zod";
import { getRepo } from "@/db";
import { requireHelper } from "@/tracking/server";
import { TRACKING_REQUEST_KINDS } from "@/tracking/types";
import { parseBody, route } from "../../_lib";

/** `{ kinds }`: what this helper can work. Older helpers send `{}` and only ever get "track" requests. */
const claimBody = z.object({ kinds: z.array(z.enum(TRACKING_REQUEST_KINDS)).min(1).max(TRACKING_REQUEST_KINDS.length).optional() });

/**
 * The tracking helper asks for work (and so shows the coach it is running): it gets the oldest queued
 * request, or one a helper stopped working on, as `{ request: { id, claim, filmId, youtubeId, hasRun } }`,
 * or `{ request: null }`. The `claim` goes back as `X-Helper-Claim` on every call about the request; `hasRun`
 * says the film already has a run, which stays as it is unless the request delivers. `kind` says what to do;
 * a "field" request also carries `field` (the coach's anchors and the film's shots, in YouTube time).
 */
export const POST = route(async (req: Request) => {
  await requireHelper(req);
  const text = (await req.clone().text()).trim();
  const { kinds } = text ? await parseBody(req, claimBody) : {};
  const repo = await getRepo();
  return NextResponse.json({ request: await repo.claimTrackingRequest(kinds ?? ["track"]) });
});
