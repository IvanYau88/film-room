import { NextResponse } from "next/server";
import { z } from "zod";
import { getRepo } from "@/db";
import { requireCoach } from "@/tracking/server";
import { HttpError, parseBody, route, type Ctx } from "../../../../_lib";

const bodySchema = z.object({
  trackIds: z.array(z.int().min(1)).min(1).max(500),
  /** true: the other team; false: take the mark off. */
  opponent: z.boolean(),
});

/**
 * Mark whole tracks as the other team in a game against another team, or take the mark off. Marked tracks stay
 * on the overlay and in the field numbers but are never offered a name. Names already on them are kept.
 */
export const PUT = route(async (req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const body = await parseBody(req, bodySchema);
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const known = new Set((await repo.getTrackEnds(run.id)).map((t) => t.trackId));
  const wanted = [...new Set(body.trackIds)];
  const missing = wanted.find((t) => !known.has(t));
  if (missing !== undefined) throw new HttpError(404, `Track ${missing} is not in this film's tracking`);
  const opponentTracks = await repo.setTracksOpponent(run.id, wanted, body.opponent);
  return NextResponse.json({ opponentTracks });
});
