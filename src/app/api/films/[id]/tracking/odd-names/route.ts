import { NextResponse } from "next/server";
import { z } from "zod";
import { getRepo } from "@/db";
import { notToName } from "@/tracking/hidden";
import { oddNames } from "@/tracking/odd-names";
import { requireCoach } from "@/tracking/server";
import { HttpError, parseBody, route, type Ctx } from "../../../../_lib";

/** Names to check: named tracks that look more like another player (`odd-names.ts`), oddest first, in YouTube time. */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const offset = run.youtubeOffsetSec;
  const [tracks, labels, confirmed] = await Promise.all([
    repo.getTrackEnds(run.id),
    repo.listTrackLabels(run.id),
    repo.getNameChecks(run.id),
  ]);
  const odd = oddNames(tracks, labels, new Set(notToName(run)), confirmed);
  return NextResponse.json({ odd: odd.map((o) => ({ ...o, startT: o.startT + offset, endT: o.endT + offset })) });
});

const confirmSchema = z.object({ trackId: z.int().min(1), playerId: z.uuid() });

/** The coach confirmed a track's name ("Looks right", or picked who it is): the check does not ask again. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const body = await parseBody(req, confirmSchema);
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  await repo.addNameCheck(run.id, body);
  return NextResponse.json({ ok: true });
});
