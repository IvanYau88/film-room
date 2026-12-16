import { NextResponse } from "next/server";
import { z } from "zod";
import { getRepo } from "@/db";
import type { Mat3 } from "@/tracking/field";
import { venueProposalSchema } from "@/tracking/venue-proposal";
import { helperClaim, lostRequest, requireHelper } from "@/tracking/server";
import { isUuid, parseBody, route, type Ctx } from "../../../../_lib";

/** A long game is a few hundred stretches of flight at most. */
const MAX_PROPOSALS = 1000;

const resultSchema = z.object({
  stretches: z.int().min(0).max(100_000),
  /** Each `t` is in YouTube seconds. */
  proposals: z.array(venueProposalSchema).max(MAX_PROPOSALS),
});

/**
 * The helper delivers a "field" request (Fill in this film): its venue-matching proposals replace the
 * film's unanswered ones, for the coach to check and accept in the Field panel. 409 if it lost the request.
 */
export const POST = route(async (req: Request, { params }: Ctx) => {
  await requireHelper(req);
  const claim = helperClaim(req);
  const { id } = await params;
  if (!isUuid(id)) throw lostRequest();
  const { proposals, stretches } = await parseBody(req, resultSchema);
  const done = await (await getRepo()).finishFieldRequest(
    id,
    claim,
    proposals.map((p) => ({
      t: p.t,
      field: p.field,
      size: p.size ?? null,
      homography: p.homography as Mat3,
      match: { venue: p.venue, inliers: p.inliers, alignment: p.alignment },
    })),
    stretches,
  );
  if (!done) throw lostRequest();
  return NextResponse.json({ ok: true, proposals: proposals.length });
});
