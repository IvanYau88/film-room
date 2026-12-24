import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { requireAdmin, trackedRun } from "@/tracking/server";
import { wrongShirts } from "@/tracking/shirts";
import { route, type Ctx } from "../../../../_lib";

/** Names on a track whose shirt reads as the other team's (`shirts.ts`), earliest first, in YouTube time. */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const repo = await getRepo();
  const run = await trackedRun(repo, id);
  const offset = run.youtubeOffsetSec;
  const [tracks, labels] = await Promise.all([repo.getTrackSpans(run.id), repo.listTrackLabels(run.id)]);
  const { teamShirt, flagged } = wrongShirts(tracks, labels, new Set(run.hiddenTracks));
  return NextResponse.json({
    teamShirt,
    flagged: flagged.map((f) => ({ ...f, startT: f.startT + offset, endT: f.endT + offset })),
  });
});
