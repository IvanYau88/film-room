import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { notToName } from "@/tracking/hidden";
import { namingProgress } from "@/tracking/progress";
import { requireAdmin, trackedRun } from "@/tracking/server";
import { route, type Ctx } from "../../../../_lib";

/** How much of the film is named, per shot and per player (`progress.ts`), in YouTube time. */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const repo = await getRepo();
  const run = await trackedRun(repo, id);
  const [tracks, labels] = await Promise.all([repo.getTrackSpans(run.id), repo.listTrackLabels(run.id)]);
  const p = namingProgress(tracks, labels, notToName(run), run.sceneCuts, run.trackedSpan);
  const offset = run.youtubeOffsetSec;
  return NextResponse.json({ ...p, shots: p.shots.map((s) => ({
      ...s,
      start: s.start + offset,
      end: s.end + offset,
      busiest: s.busiest && { ...s.busiest, t: s.busiest.t + offset },
    })), });
});
