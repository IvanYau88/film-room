import { NextResponse } from "next/server";
import { z } from "zod";
import { getRepo } from "@/db";
import { exclusiveName } from "@/tracking/conflict-fix";
import { notToName } from "@/tracking/hidden";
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

/**
 * Name (or clear) a tracked player. A player is on one box at a time (`exclusiveName`): where the coach is
 * looking, the name moves here from any other box; a whole-track name stops short of another box's name
 * elsewhere. `cleared` and `trimmed` say what that changed, in YouTube time.
 */
export const PUT = route(async (req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const body = await parseBody(req, bodySchema);
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const track = (await repo.getTrackEnds(run.id)).find((t) => t.trackId === body.trackId);
  if (!track) throw new HttpError(404, `Track ${body.trackId} is not in this film's tracking`);
  const offset = run.youtubeOffsetSec;
  const at = body.atSec - offset;
  const clamped = Math.min(Math.max(at, track.firstT), track.lastT);
  const wanted = {
    startT: body.scope === "from" ? clamped : track.firstT,
    endT: body.scope === "until" ? clamped : track.lastT,
  };
  const { range, clears } = body.playerId
    ? exclusiveName(await repo.listTrackLabels(run.id), new Set(notToName(run)), track.trackId, body.playerId, wanted, clamped)
    : { range: wanted, clears: [] };
  const labels = await repo.setTrackLabel(run.id, track.trackId, range, body.playerId, clears);
  return NextResponse.json({
    labels,
    cleared: clears.map((c) => ({ trackId: c.trackId, startT: c.startT + offset, endT: c.endT + offset })),
    trimmed: range.startT > wanted.startT || range.endT < wanted.endT,
  });
});
