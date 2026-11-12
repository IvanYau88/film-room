import { getRepo } from "@/db";
import { requireCoach } from "@/tracking/server";
import { HttpError, route, type Ctx } from "../../../../../_lib";

/**
 * A track's thumbnail strip (JPEG). Pass the run id as `?run=`: a new run reuses track ids, so the
 * browser may keep a picture only as long as the run it came from.
 */
export const GET = route(async (req: Request, { params }: Ctx<"id" | "trackId">) => {
  await requireCoach();
  const { id, trackId } = await params;
  const track = Number(trackId);
  if (!Number.isInteger(track) || track < 1) throw new HttpError(404, "No such track");
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const asked = new URL(req.url).searchParams.get("run");
  if (asked && asked !== run.id) throw new HttpError(404, "That tracking run was replaced");
  const data = await repo.getTrackThumb(run.id, track);
  if (!data) throw new HttpError(404, "No picture of this track");
  return new Response(new Uint8Array(data), {
    headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=86400, immutable" },
  });
});
