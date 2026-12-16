import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { requireAdmin, trackedRun } from "@/tracking/server";
import { likelySwaps, swapChecksOf } from "@/tracking/swaps";
import { route, type Ctx } from "../../../../_lib";

/** Likely swaps across the film (`swaps.ts`), surest first, in YouTube time. Empty until `tracker reid` ran. */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const repo = await getRepo();
  const run = await trackedRun(repo, id);
  const [header, labels] = await Promise.all([repo.getTrackingHeader(run.id), repo.listTrackLabels(run.id)]);
  const offset = run.youtubeOffsetSec;
  const swaps = likelySwaps(swapChecksOf(header), labels, new Set(run.hiddenTracks));
  return NextResponse.json({
    checked: Array.isArray(header.swap_checks),
    swaps: swaps.map((s) => ({ ...s, startT: s.startT + offset, endT: s.endT + offset, checkT: s.checkT + offset })),
  });
});
