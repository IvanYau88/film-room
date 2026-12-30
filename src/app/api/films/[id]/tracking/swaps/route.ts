import { NextResponse } from "next/server";
import { openRun, requireAdmin } from "@/tracking/server";
import { likelySwaps, swapChecksOf } from "@/tracking/swaps";
import { route, type Ctx } from "../../../../_lib";

/** Likely swaps across the film (`swaps.ts`), surest first, in YouTube time. Empty until `tracker reid` ran. */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { repo, run } = await openRun((await params).id);
  const [header, labels] = await Promise.all([repo.getTrackingHeader(run.id), repo.listTrackLabels(run.id)]);
  const offset = run.youtubeOffsetSec;
  const swaps = likelySwaps(swapChecksOf(header), labels, new Set(run.hiddenTracks));
  return NextResponse.json({
    checked: Array.isArray(header.swap_checks),
    swaps: swaps.map((s) => ({ ...s, startT: s.startT + offset, endT: s.endT + offset, checkT: s.checkT + offset })),
  });
});
