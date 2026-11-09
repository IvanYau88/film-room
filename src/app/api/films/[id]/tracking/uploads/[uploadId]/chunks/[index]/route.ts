import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { requireCoach } from "@/tracking/server";
import { chunkFileName, MAX_UPLOAD_PART_BYTES } from "@/tracking/upload";
import { HttpError, isUuid, readBody, route, type Ctx } from "../../../../../../../_lib";

/** One chunk of an upload, as the worker wrote it (`chunks/NNNN.json.gz`), checked when the upload finishes. */
export const PUT = route(async (req: Request, { params }: Ctx<"id" | "uploadId" | "index">) => {
  await requireCoach();
  const { id, uploadId, index: indexText } = await params;
  if (!isUuid(id) || !isUuid(uploadId) || !/^\d{1,6}$/.test(indexText)) throw new HttpError(404, "Not found");
  const index = Number(indexText);
  const repo = await getRepo();
  const listed = await repo.trackingUploadChunkIndexes(id, uploadId);
  if (!listed)
    throw new HttpError(404, "This upload is gone (a newer upload replaced it, or it expired). Upload the folder again.");
  const name = chunkFileName(index);
  if (!listed.includes(index)) throw new HttpError(422, `${name} is not listed in the uploaded header.json`);
  const data = await readBody(req, MAX_UPLOAD_PART_BYTES, name);
  // Gzip's magic number: catch a wrong file now rather than when the upload finishes.
  if (data.length < 2 || data[0] !== 0x1f || data[1] !== 0x8b) throw new HttpError(422, `${name} is not a gzip file`);
  await repo.putTrackingUploadChunk(uploadId, index, data);
  return new NextResponse(null, { status: 204 });
});
