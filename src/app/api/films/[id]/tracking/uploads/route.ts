import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { parseTrackingHeader, TrackingSchemaError } from "@/tracking/schema";
import { requireCoach } from "@/tracking/server";
import { MAX_UPLOAD_PART_BYTES } from "@/tracking/upload";
import { HttpError, isUuid, readBody, route, type Ctx } from "../../../../_lib";

/**
 * Start a browser upload of a finished tracker job (`src/tracking/upload.ts`): the body is the job's
 * header.json. Its chunks follow one per request, then a POST to the upload finishes it. Nothing changes
 * the film's tracking until then.
 */
export const POST = route(async (req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const repo = await getRepo();
  if (!isUuid(id) || !(await repo.getFilm(id))) throw new HttpError(404, "Film not found");
  const body = await readBody(req, MAX_UPLOAD_PART_BYTES, "header.json");
  let raw: unknown;
  try {
    raw = JSON.parse(body.toString("utf8"));
  } catch {
    throw new HttpError(422, "header.json is not valid JSON");
  }
  let indexes: number[];
  try {
    indexes = parseTrackingHeader(raw).chunks.items.map((item) => item.index);
  } catch (error) {
    if (error instanceof TrackingSchemaError) throw new HttpError(422, `header.json: ${error.message}`);
    throw error;
  }
  const uploadId = await repo.startTrackingUpload(id, raw as Record<string, unknown>, indexes);
  return NextResponse.json({ uploadId, chunks: indexes.length }, { status: 201 });
});
