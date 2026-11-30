import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { requireCoach } from "@/tracking/server";
import { HttpError, route, type Ctx } from "../../../../_lib";

/**
 * For each player named on this film, the track to show as their picture (`.../thumbs/<track>`): the one
 * named as them for longest, so the "Who is this?" panel can put a face to each suggested name.
 */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const hidden = new Set(run.hiddenTracks);
  const best = new Map<string, { trackId: number; sec: number }>();
  for (const l of await repo.listTrackLabels(run.id)) {
    if (hidden.has(l.trackId)) continue;
    const sec = l.endT - l.startT;
    const cur = best.get(l.playerId);
    if (!cur || sec > cur.sec) best.set(l.playerId, { trackId: l.trackId, sec });
  }
  return NextResponse.json({ runId: run.id, photos: Object.fromEntries([...best].map(([p, b]) => [p, b.trackId])) });
});
