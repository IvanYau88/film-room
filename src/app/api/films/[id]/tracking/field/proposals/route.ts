import { NextResponse } from "next/server";
import { z } from "zod";
import { getRepo } from "@/db";
import { FIELD_IDS, PITCH_LIMITS, type Mat3 } from "@/tracking/field";
import { requireAdmin } from "@/tracking/server";
import { HttpError, parseBody, route, type Ctx } from "../../../../../_lib";

/** Most proposals one upload may carry: a long game is a few dozen drone flights. */
const MAX_PROPOSALS = 500;

const onYoutube = <T extends { t: number }>(anchors: T[], offset: number) => anchors.map((a) => ({ ...a, t: a.t + offset }));

async function load(filmId: string) {
  const repo = await getRepo();
  const run = await repo.getTrackingRun(filmId);
  if (!run) throw new HttpError(404, "This film has no tracking");
  return { repo, run };
}

const proposalsSchema = z.object({
  kind: z.literal("film-room-venue-proposals"),
  version: z.literal(1),
  video_sha256: z.string().min(16).max(128),
  proposals: z
    .array(
      z.object({
        /** File time of the matched frame. */
        t: z.number().min(0),
        venue: z.string().trim().min(1).max(200),
        field: z.enum(FIELD_IDS),
        size: z
          .object({
            length: z.number().min(PITCH_LIMITS.length[0]).max(PITCH_LIMITS.length[1]),
            width: z.number().min(PITCH_LIMITS.width[0]).max(PITCH_LIMITS.width[1]),
          })
          .nullish(),
        homography: z.array(z.number().finite()).length(9),
        inliers: z.int().min(0),
        alignment: z.number().min(-1).max(1),
      }),
    )
    .max(MAX_PROPOSALS),
});

/**
 * Upload venue matching's proposals (`tracker venue-match`, README "Venue matching"): one proposed anchor per
 * matched stretch of the film, replacing any proposals not yet answered. Refused for another video.
 */
export const POST = route(async (req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const body = await parseBody(req, proposalsSchema);
  const { repo, run } = await load(id);
  const header = await repo.getTrackingHeader(run.id);
  const sha = (header.video as { sha256?: string } | undefined)?.sha256;
  if (sha && sha !== body.video_sha256) {
    throw new HttpError(422, "These proposals were made on another video than this film's tracking");
  }
  const anchors = await repo.replaceProposedAnchors(
    run.id,
    body.proposals
      .filter((p) => p.t <= run.durationSec)
      .map((p) => ({
        t: p.t,
        field: p.field,
        points: [],
        size: p.size ?? null,
        traces: null,
        homography: p.homography as Mat3,
        match: { venue: p.venue, inliers: p.inliers, alignment: p.alignment },
      })),
  );
  return NextResponse.json({ anchors: onYoutube(anchors, run.youtubeOffsetSec) });
});

const answerSchema = z.object({ ids: z.array(z.uuid()).min(1).max(MAX_PROPOSALS), accept: z.boolean() });

/** Accept proposed anchors (they map the field from now on) or reject them (removed). */
export const PUT = route(async (req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const { ids, accept } = await parseBody(req, answerSchema);
  const { repo, run } = await load(id);
  const anchors = await repo.answerProposedAnchors(run.id, ids, accept);
  return NextResponse.json({ anchors: onYoutube(anchors, run.youtubeOffsetSec) });
});
