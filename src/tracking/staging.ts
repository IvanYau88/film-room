import { HttpError, isUuid, readBody } from "@/app/api/_lib";
import type { Repo } from "@/db/repo";
import { prepareRun, TrackingImportError, uploadSource, type PreparedRun } from "./import";
import { parseTrackingHeader, TrackingSchemaError } from "./schema";
import { chunkFileName, MAX_UPLOAD_PART_BYTES } from "./upload";

/**
 * The staged, checked path every uploaded result takes, whoever sends it: the coach's browser
 * (`/api/films/[id]/tracking/uploads`) or the tracking helper (`/api/tracker-helper/...`). A result arrives
 * as header.json and then one chunk per request (a function request body is capped at about 4.5 MB on
 * Vercel), is staged in the database, and is checked as a whole by `prepareRun` before it can replace
 * anything. Callers have already decided who may do this and for which film.
 */

const GONE = "This upload is gone (a newer upload replaced it, or it expired). Upload the folder again.";

/** Start an upload for a film from the request body (the job's header.json). */
export async function stageHeader(repo: Repo, filmId: string, req: Request): Promise<{ uploadId: string; chunks: number }> {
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
  const uploadId = await repo.startTrackingUpload(filmId, raw as Record<string, unknown>, indexes);
  return { uploadId, chunks: indexes.length };
}

/** Stage one chunk of an upload; the request body is the chunk file as the worker wrote it. */
export async function stageChunk(repo: Repo, filmId: string, uploadId: string, indexText: string, req: Request): Promise<void> {
  if (!isUuid(uploadId) || !/^\d{1,6}$/.test(indexText)) throw new HttpError(404, "Not found");
  const index = Number(indexText);
  const listed = await repo.trackingUploadChunkIndexes(filmId, uploadId);
  if (!listed) throw new HttpError(404, GONE);
  const name = chunkFileName(index);
  if (!listed.includes(index)) throw new HttpError(422, `${name} is not listed in the uploaded header.json`);
  const data = await readBody(req, MAX_UPLOAD_PART_BYTES, name);
  // Gzip's magic number: catch a wrong file now rather than when the upload finishes.
  if (data.length < 2 || data[0] !== 0x1f || data[1] !== 0x8b) throw new HttpError(422, `${name} is not a gzip file`);
  await repo.putTrackingUploadChunk(uploadId, index, data);
}

/** Check a whole staged upload exactly as an import from the tracker is checked. A missing or broken chunk is a 422. */
export async function checkStagedRun(repo: Repo, filmId: string, uploadId: string): Promise<PreparedRun> {
  const header = await repo.getTrackingUploadHeader(filmId, uploadId);
  if (!header) throw new HttpError(404, GONE);
  try {
    return await prepareRun(uploadSource(header, (index) => repo.getTrackingUploadChunk(uploadId, index)));
  } catch (error) {
    if (error instanceof TrackingImportError || error instanceof TrackingSchemaError) throw new HttpError(422, error.message);
    throw error;
  }
}
