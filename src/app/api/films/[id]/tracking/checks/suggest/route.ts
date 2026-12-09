import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { suggestCheckFrames } from "@/tracking/detector-checks";
import { requireAdmin } from "@/tracking/server";
import { HttpError, route, type Ctx } from "../../../../../_lib";

/**
 * Frames worth checking for detector training (`suggestCheckFrames`): where tracks start, end or flicker mid-shot,
 * spread over shots and away from frames already checked. YouTube time; breaks in the practice sections are left out.
 */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const offset = run.youtubeOffsetSec;
  const [tracks, checks, sections] = await Promise.all([repo.getTrackEnds(run.id), repo.listDetectorChecks(id), repo.listSections(id)]);
  const breaks = sections.filter((s) => s.kind === "break");
  const frames = suggestCheckFrames(
    tracks,
    run.sceneCuts,
    run.trackedSpan,
    new Set(run.hiddenTracks),
    checks.map((c) => c.t - offset),
    { include: (t) => !breaks.some((b) => t + offset >= b.startSec && t + offset < b.endSec) },
  );
  return NextResponse.json({ frames: frames.map((f) => ({ ...f, t: f.t + offset })) });
});
