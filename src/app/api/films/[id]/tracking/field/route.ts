import { NextResponse } from "next/server";
import { z } from "zod";
import { getRepo } from "@/db";
import { checkAnchor, FIELD_IDS, FIELDS, LANDMARK_IDS, landmarks } from "@/tracking/field";
import { requireCoach } from "@/tracking/server";
import { toFileTime } from "@/tracking/schema";
import { HttpError, isUuid, parseBody, route, type Ctx } from "../../../../_lib";

async function load(filmId: string) {
  const repo = await getRepo();
  const run = await repo.getTrackingRun(filmId);
  if (!run) throw new HttpError(404, "This film has no tracking");
  return { repo, run };
}

/** Times of anchors, on the YouTube clock. */
const onYoutube = <T extends { t: number }>(anchors: T[], offset: number) => anchors.map((a) => ({ ...a, t: a.t + offset }));

/** The film's field anchors, the marks a coach can click on each field size, and whether the drone's motion was recorded. */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const { repo, run } = await load(id);
  return NextResponse.json({
    anchors: onYoutube(await repo.listFieldAnchors(run.id), run.youtubeOffsetSec),
    cameraMotion: run.cameraMotion,
    fields: FIELD_IDS.map((f) => ({ ...FIELDS[f], landmarks: landmarks(FIELDS[f]) })),
  });
});

const unit = z.number().min(0).max(1);
const anchorSchema = z.object({
  /** YouTube time of the frame the marks were clicked on. */
  t: z.number().min(0),
  field: z.enum(FIELD_IDS),
  points: z
    .array(z.object({ landmark: z.enum(LANDMARK_IDS), image: z.tuple([unit, unit]) }))
    .min(4)
    .max(LANDMARK_IDS.length),
});

/** Anchor a frame: the field marks the coach clicked on it. Refused with the reason when they do not fit a field. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const body = await parseBody(req, anchorSchema);
  const { repo, run } = await load(id);
  const check = checkAnchor(FIELDS[body.field], body.points);
  if (check.problem) throw new HttpError(400, check.problem);
  const anchors = await repo.addFieldAnchor(run.id, { ...body, t: toFileTime(body.t, run.youtubeOffsetSec) });
  return NextResponse.json({ anchors: onYoutube(anchors, run.youtubeOffsetSec), maxErrorM: check.maxErrorM });
});

/** Remove an anchor (?anchor=<id>). */
export const DELETE = route(async (req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const anchorId = new URL(req.url).searchParams.get("anchor") ?? "";
  const { repo, run } = await load(id);
  if (!isUuid(anchorId) || !(await repo.deleteFieldAnchor(run.id, anchorId))) throw new HttpError(404, "No such anchor");
  return NextResponse.json({ anchors: onYoutube(await repo.listFieldAnchors(run.id), run.youtubeOffsetSec) });
});
