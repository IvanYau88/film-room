import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { findCrossings } from "@/tracking/crossings";
import { requireAdmin } from "@/tracking/server";
import { toFileTime } from "@/tracking/schema";
import { HttpError, route, type Ctx } from "../../../../_lib";

/** Longest window one request may ask for, in seconds (about a long point). */
const MAX_WINDOW_SEC = 300;

/**
 * Crossings between ?from and ?to (YouTube seconds): where two boxes overlapped and came apart, with at least
 * one of them named (`crossings.ts`), for the coach to check for a swapped name.
 */
export const GET = route(async (req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const url = new URL(req.url);
  const from = Number(url.searchParams.get("from"));
  const to = Number(url.searchParams.get("to"));
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from || to - from > MAX_WINDOW_SEC) {
    throw new HttpError(400, `from and to must be seconds, at most ${MAX_WINDOW_SEC} apart`);
  }
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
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
