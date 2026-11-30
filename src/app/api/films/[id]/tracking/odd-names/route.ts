import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { notToName } from "@/tracking/hidden";
import { oddNames } from "@/tracking/odd-names";
import { requireCoach } from "@/tracking/server";
import { HttpError, route, type Ctx } from "../../../../_lib";

/** Names to check: named tracks that look more like another player (`odd-names.ts`), oddest first, in YouTube time. */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const offset = run.youtubeOffsetSec;
  const [tracks, labels] = await Promise.all([repo.getTrackEnds(run.id), repo.listTrackLabels(run.id)]);
  const odd = oddNames(tracks, labels, new Set(notToName(run)));
  return NextResponse.json({ odd: odd.map((o) => ({ ...o, startT: o.startT + offset, endT: o.endT + offset })) });
});
