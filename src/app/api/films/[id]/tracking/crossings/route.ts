import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { findCrossings } from "@/tracking/crossings";
import { requireAdmin, trackedRun } from "@/tracking/server";
import { toFileTime } from "@/tracking/schema";
import { route, type Ctx, secondsWindow } from "../../../../_lib";

/** Longest window one request may ask for, in seconds (about a long point). */
const MAX_WINDOW_SEC = 300;

/**
 * Crossings between ?from and ?to (YouTube seconds): where two boxes overlapped and came apart, with at least
 * one of them named (`crossings.ts`), for the coach to check for a swapped name.
 */
export const GET = route(async (req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const { from, to } = secondsWindow(req, MAX_WINDOW_SEC);
  const repo = await getRepo();
  const run = await trackedRun(repo, id);
  const offset = run.youtubeOffsetSec;
  const [frames, labels] = await Promise.all([
    repo.trackingFrames(run.id, toFileTime(from, offset), toFileTime(to, offset)),
    repo.listTrackLabels(run.id),
  ]);
  const crossings = findCrossings(frames, labels, new Set(run.hiddenTracks));
  return NextResponse.json({
    crossings: crossings.map((c) => ({ ...c, startT: c.startT + offset, endT: c.endT + offset, checkT: c.checkT + offset })),
  });
});
