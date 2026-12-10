import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { anchorField, checkAnchor } from "@/tracking/field";
import { requireAdmin } from "@/tracking/server";
import { HttpError, isUuid, route, type Ctx } from "../../../../../_lib";

/**
 * An anchor as a file for venue matching (README "Venue matching"): its frame time, field and frame-to-field
 * mapping, and the video's SHA-256, for `tracker venue-save` to cut the picture from the video and make the
 * venue. ?anchor=<id>.
 */
export const GET = route(async (req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const anchorId = new URL(req.url).searchParams.get("anchor") ?? "";
  const repo = await getRepo();
  const [film, run] = await Promise.all([repo.getFilm(id), repo.getTrackingRun(id)]);
  if (!film || !run) throw new HttpError(404, "This film has no tracking");
  const anchor = isUuid(anchorId) ? (await repo.listFieldAnchors(run.id)).find((a) => a.id === anchorId) : undefined;
  if (!anchor || anchor.proposed) throw new HttpError(404, "No such anchor");
  const field = anchorField(anchor);
  const homography = anchor.homography ?? checkAnchor(field, anchor.points).homography;
  if (!homography) throw new HttpError(422, "This anchor does not map the field");
  const header = await repo.getTrackingHeader(run.id);
  const sha = (header.video as { sha256?: string } | undefined)?.sha256 ?? null;
  const name = `${film.title} ${Math.floor(anchor.t / 60)}m${String(Math.round(anchor.t % 60)).padStart(2, "0")}s`;
  const doc = {
    kind: "film-room-anchor",
    version: 1,
    name,
    field: anchor.field,
    size: anchor.size ?? null,
    length: field.length,
    width: field.width,
    homography,
    t: anchor.t,
    videoSha256: sha,
  };
  return NextResponse.json(doc, {
    headers: { "Content-Disposition": `attachment; filename="anchor-${anchor.id.slice(0, 8)}.json"` },
  });
});
