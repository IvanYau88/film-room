import { NextResponse } from "next/server";
import { notToName } from "@/tracking/hidden";
import { namingProgress } from "@/tracking/progress";
import { openRun, requireAdmin } from "@/tracking/server";
import { route, type Ctx } from "../../../../_lib";

/** How much of the film is named, per shot and per player (`progress.ts`), in YouTube time. */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { repo, run } = await openRun((await params).id);
  const [tracks, labels] = await Promise.all([repo.getTrackEnds(run.id), repo.listTrackLabels(run.id)]);
  const p = namingProgress(tracks, labels, notToName(run), run.sceneCuts, run.trackedSpan);
  const offset = run.youtubeOffsetSec;
  return NextResponse.json({ ...p, shots: p.shots.map((s) => ({
      ...s,
      start: s.start + offset,
      end: s.end + offset,
      busiest: s.busiest && { ...s.busiest, t: s.busiest.t + offset },
    })), });
});
