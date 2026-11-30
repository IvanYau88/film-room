import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { requireCoach } from "@/tracking/server";
import { wrongShirts } from "@/tracking/shirts";
import { HttpError, route, type Ctx } from "../../../../_lib";

/** Names on a track whose shirt reads as the other team's (`shirts.ts`), earliest first, in YouTube time. */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const offset = run.youtubeOffsetSec;
  const [tracks, labels] = await Promise.all([repo.getTrackEnds(run.id), repo.listTrackLabels(run.id)]);
  const { teamShirt, flagged } = wrongShirts(tracks, labels, new Set(run.hiddenTracks));
  return NextResponse.json({
    teamShirt,
    flagged: flagged.map((f) => ({ ...f, startT: f.startT + offset, endT: f.endT + offset })),
  });
});
