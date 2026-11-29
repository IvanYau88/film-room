import { NextResponse } from "next/server";
import { z } from "zod";
import { getRepo } from "@/db";
import { requireCoach } from "@/tracking/server";
import { HttpError, parseBody, route, type Ctx } from "../../../../_lib";

const bodySchema = z.object({
  trackId: z.int().min(1),
  playerId: z.uuid().nullable(),
  /**
   * "track": the whole track. "from": from `atSec` to the end of the track (fixes a swap). "until": from the
   * track's start to `atSec` (fixes a swap whose later names are the right ones).
   */
  scope: z.enum(["track", "from", "until"]),
  /** YouTube time the coach was looking at. */
  atSec: z.number(),
});

/** Name (or clear) a tracked player. */
export const PUT = route(async (req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const body = await parseBody(req, bodySchema);
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const track = (await repo.getTrackEnds(run.id)).find((t) => t.trackId === body.trackId);
  if (!track) throw new HttpError(404, `Track ${body.trackId} is not in this film's tracking`);
  const at = body.atSec - run.youtubeOffsetSec;
  const clamped = Math.min(Math.max(at, track.firstT), track.lastT);
  const startT = body.scope === "from" ? clamped : track.firstT;
  const endT = body.scope === "until" ? clamped : track.lastT;
  const labels = await repo.setTrackLabel(run.id, track.trackId, { startT, endT }, body.playerId);
  return NextResponse.json({ labels });
});
