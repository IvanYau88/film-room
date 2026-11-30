import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { nameConflicts } from "@/tracking/conflicts";
import { notToName } from "@/tracking/hidden";
import { requireCoach } from "@/tracking/server";
import { HttpError, route, type Ctx } from "../../../../_lib";

/** Every place one player is named on two boxes at once (`conflicts.ts`), earliest first, in YouTube time. */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const offset = run.youtubeOffsetSec;
  const conflicts = nameConflicts(await repo.listTrackLabels(run.id), new Set(notToName(run)));
  return NextResponse.json({
    conflicts: conflicts.map((c) => ({ ...c, startT: c.startT + offset, endT: c.endT + offset })),
  });
});
