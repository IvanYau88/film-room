import { NextResponse } from "next/server";
import { z } from "zod";
import { getRepo } from "@/db";
import { requireCoach } from "@/tracking/server";
import type { HiddenTrack } from "@/tracking/types";
import { HttpError, parseBody, route, type Ctx } from "../../../../_lib";

async function load(filmId: string) {
  const repo = await getRepo();
  const run = await repo.getTrackingRun(filmId);
  if (!run) throw new HttpError(404, "This film has no tracking");
  return { repo, run };
}

/** The hidden tracks on the YouTube clock, for the Show hidden list. */
async function hiddenTracks(filmId: string): Promise<HiddenTrack[]> {
  const { repo, run } = await load(filmId);
  const hidden = new Set(run.hiddenTracks);
  return (await repo.getTrackEnds(run.id))
    .filter((t) => hidden.has(t.trackId))
    .map((t) => ({
      trackId: t.trackId,
      startSec: t.firstT + run.youtubeOffsetSec,
      endSec: t.lastT + run.youtubeOffsetSec,
    }));
}

export const GET = route(async (_req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  return NextResponse.json({ hidden: await hiddenTracks(id) });
});

const bodySchema = z.object({
  trackId: z.int().min(1),
  /** true: "Not a player" for the whole track; false: restore it. */
  hidden: z.boolean(),
});

/** Mark a whole track "Not a player" (bench, passers-by), or restore it. Names given to it are kept. */
export const PUT = route(async (req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const body = await parseBody(req, bodySchema);
  const { repo, run } = await load(id);
  if (!(await repo.getTrackEnds(run.id)).some((t) => t.trackId === body.trackId)) {
    throw new HttpError(404, `Track ${body.trackId} is not in this film's tracking`);
  }
  const ids = await repo.setTrackHidden(run.id, body.trackId, body.hidden);
  return NextResponse.json({ hiddenTracks: ids, hidden: await hiddenTracks(id) });
});
