import { NextResponse } from "next/server";
import { z } from "zod";
import { getRepo } from "@/db";
import { checkAnchor, FIELD_IDS, FIELDS, fieldSpec, LANDMARK_IDS, landmarks, measurePitch, PITCH_LIMITS, type PitchFit } from "@/tracking/field";
import { FEATURE_IDS, features, fitAnchor } from "@/tracking/field-fit";
import { requireAdmin, requireCoach } from "@/tracking/server";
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
    fields: FIELD_IDS.map((f) => ({
      ...FIELDS[f],
      landmarks: landmarks(FIELDS[f]),
      features: features(FIELDS[f]).map(({ id, label, shape }) => ({ id, label, kind: shape.kind })),
    })),
  });
});

const unit = z.number().min(0).max(1);
const anchorSchema = z.object({
  /** YouTube time of the frame the marks were clicked on. */
  t: z.number().min(0),
  field: z.enum(FIELD_IDS),
  points: z
    .array(z.object({ landmark: z.enum(LANDMARK_IDS), image: z.tuple([unit, unit]) }))
    .max(LANDMARK_IDS.length),
  /** Paint lines and curves traced by a few clicks each; with them the anchor needs fewer marks. */
  traces: z
    .array(z.object({ feature: z.enum(FEATURE_IDS), image: z.array(z.tuple([unit, unit])).min(2).max(40) }))
    .max(FEATURE_IDS.length)
    .optional(),
  /** Soccer pitch only: the size, when the coach knows it. Without it the size is measured from the clicks. */
  size: z
    .object({
      length: z.number().min(PITCH_LIMITS.length[0]).max(PITCH_LIMITS.length[1]),
      width: z.number().min(PITCH_LIMITS.width[0]).max(PITCH_LIMITS.width[1]),
    })
    .nullish(),
  /** An anchor this one replaces (the coach moved one of its marks); kept if the new one is refused. */
  replaces: z.string().uuid().optional(),
});

/** Anchor a frame: the field marks the coach clicked on it. Refused with the reason when they do not fit a field. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const body = await parseBody(req, anchorSchema);
  const { repo, run } = await load(id);
  const soccer = FIELDS[body.field].kind === "soccer";
  const t = toFileTime(body.t, run.youtubeOffsetSec);
  const traces = body.traces ?? [];

  if (traces.length > 0) {
    // Traced paint: fit the mapping (and, on a soccer pitch, the size the clicks reach) and keep the fit.
    const fit = fitAnchor(body.field, body.points, traces, soccer ? (body.size ?? null) : null);
    if (fit.problem || !fit.homography) throw new HttpError(400, fit.problem ?? "These clicks do not fit a flat field");
    const anchors = await repo.addFieldAnchor(
      run.id,
      { t, field: body.field, points: body.points, size: fit.pitch?.size ?? null, traces, homography: fit.homography },
      body.replaces,
    );
    if (!anchors) throw new HttpError(404, "No such anchor");
    return NextResponse.json({ anchors: onYoutube(anchors, run.youtubeOffsetSec), maxErrorM: fit.maxErrorM, pitch: fit.pitch });
  }

  // A soccer pitch's size comes from the coach, else from the clicks; an ultimate field's size is fixed.
  const pitch: PitchFit | null = !soccer
    ? null
    : body.size
      ? { size: body.size, measured: { length: "given", width: "given" }, plusMinusM: { length: null, width: null }, rmsM: null }
      : measurePitch(body.points);
  const size = pitch?.size ?? null;
  const check = checkAnchor(fieldSpec(body.field, size), body.points);
  if (check.problem) throw new HttpError(400, check.problem);
  const anchors = await repo.addFieldAnchor(run.id, { t, field: body.field, points: body.points, size }, body.replaces);
  if (!anchors) throw new HttpError(404, "No such anchor");
  return NextResponse.json({
    anchors: onYoutube(anchors, run.youtubeOffsetSec),
    maxErrorM: check.maxErrorM,
    pitch,
  });
});

/** Remove an anchor (?anchor=<id>). */
export const DELETE = route(async (req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const anchorId = new URL(req.url).searchParams.get("anchor") ?? "";
  const { repo, run } = await load(id);
  if (!isUuid(anchorId) || !(await repo.deleteFieldAnchor(run.id, anchorId))) throw new HttpError(404, "No such anchor");
  return NextResponse.json({ anchors: onYoutube(await repo.listFieldAnchors(run.id), run.youtubeOffsetSec) });
});
