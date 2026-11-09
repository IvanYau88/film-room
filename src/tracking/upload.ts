import type { TrackingRunInfo } from "./types";

/**
 * Uploading a finished tracker job from the coach's browser.
 *
 * The coach picks the job's result folder (`...\jobs\<job id>\result`, or the job folder above it). The
 * browser sends header.json, then each `chunks/NNNN.json.gz` in its own request, then asks the server to
 * finish: every request stays well under Vercel's 4.5 MB function body limit however long the game is.
 * The server stages the parts and checks the whole run with `prepareRun` only when it is finished, so a
 * half-finished upload never replaces a film's run. This module runs in the browser and holds no Node code.
 */

/** Largest body one upload request carries (Vercel refuses function requests over 4.5 MB). */
export const MAX_UPLOAD_PART_BYTES = 4 * 1024 * 1024;

/** Chunk requests in flight at once. */
const PARALLEL_CHUNKS = 4;
/** Tries per request when the network drops or the server has a passing failure (5xx). */
const ATTEMPTS = 3;

export class TrackingUploadError extends Error {
  name = "TrackingUploadError";
}

/** A chunk's file name in the worker's result folder: `chunks/0007.json.gz`. */
export const chunkFileName = (index: number) => `chunks/${String(index).padStart(4, "0")}.json.gz`;

export const formatMb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** One picked file: its path inside the chosen folder (`result/chunks/0000.json.gz`) and its contents. */
export interface UploadFile {
  path: string;
  file: Blob;
}

/** The job's files in a picked folder: header.json and every chunk it lists, in order. */
export interface JobFiles {
  header: UploadFile;
  chunks: { index: number; file: UploadFile }[];
}

const normalize = (path: string) => path.replace(/\\/g, "/").replace(/^\/+/, "");
const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);

/** The header.json nearest the top of the picked folder; its folder is the job's result folder. */
export function findHeader(files: UploadFile[]): UploadFile {
  const headers = files.filter((f) => /(^|\/)header\.json$/.test(normalize(f.path)));
  if (!headers.length) {
    throw new TrackingUploadError(
      "That folder has no header.json. Choose the finished job's result folder (jobs\\<job id>\\result in the tracker's data folder).",
    );
  }
  const depth = (f: UploadFile) => normalize(f.path).split("/").length;
  const top = Math.min(...headers.map(depth));
  const nearest = headers.filter((f) => depth(f) === top);
  if (nearest.length > 1) {
    throw new TrackingUploadError("That folder holds more than one tracking job. Choose one job's result folder.");
  }
  return nearest[0]!;
}

/** Chunk indexes header.json lists. The server checks the whole header against the schema. */
export function listedChunks(headerText: string): number[] {
  let header: unknown;
  try {
    header = JSON.parse(headerText);
  } catch {
    throw new TrackingUploadError("header.json is not valid JSON. Choose the folder the tracker wrote for a finished job.");
  }
  const items = (header as { chunks?: { items?: unknown } } | null)?.chunks?.items;
  if (!Array.isArray(items) || !items.every((i) => Number.isInteger((i as { index?: unknown })?.index))) {
    throw new TrackingUploadError("header.json does not list its chunks. Is it a tracker result header?");
  }
  return items.map((i) => (i as { index: number }).index);
}

/** Every chunk the header lists, from `chunks/` next to it; refuses missing or oversized files up front. */
export function matchChunks(files: UploadFile[], header: UploadFile, indexes: number[]): JobFiles {
  const dir = parentOf(normalize(header.path));
  const byPath = new Map(files.map((f) => [normalize(f.path), f]));
  const missing: string[] = [];
  const chunks: JobFiles["chunks"] = [];
  for (const index of indexes) {
    const file = byPath.get(dir + chunkFileName(index));
    if (!file) missing.push(chunkFileName(index));
    else chunks.push({ index, file });
  }
  if (missing.length) {
    const shown = missing.length > 3 ? `${missing.slice(0, 3).join(", ")} and ${missing.length - 3} more` : missing.join(", ");
    throw new TrackingUploadError(
      `The folder is missing ${shown} that header.json lists. Choose the folder of a job that finished (status succeeded).`,
    );
  }
  for (const part of [header, ...chunks.map((c) => c.file)]) {
    if (part.file.size > MAX_UPLOAD_PART_BYTES) {
      throw new TrackingUploadError(
        `${normalize(part.path).slice(dir.length)} is ${formatMb(part.file.size)}, over the ${formatMb(MAX_UPLOAD_PART_BYTES)} a single upload request can carry.`,
      );
    }
  }
  return { header, chunks };
}

export type UploadProgress =
  { stage: "header" } | { stage: "chunks"; done: number; total: number } | { stage: "saving"; total: number };

export interface UploadOptions {
  onProgress?: (progress: UploadProgress) => void;
  signal?: AbortSignal;
  /** Injected by tests. */
  fetch?: typeof fetch;
}

/**
 * Upload a picked job folder into a film's tracking: header, chunks, then finish. On any failure the
 * staged upload is discarded and the film keeps whatever run it had.
 */
export async function uploadTrackingFolder(
  filmId: string,
  files: UploadFile[],
  { onProgress, signal, fetch: doFetch = globalThis.fetch.bind(globalThis) }: UploadOptions = {},
): Promise<TrackingRunInfo> {
  const header = findHeader(files);
  if (header.file.size > MAX_UPLOAD_PART_BYTES) {
    throw new TrackingUploadError(
      `header.json is ${formatMb(header.file.size)}, over the ${formatMb(MAX_UPLOAD_PART_BYTES)} a single upload request can carry.`,
    );
  }
  const headerText = await header.file.text();
  const job = matchChunks(files, header, listedChunks(headerText));
  const base = `/api/films/${filmId}/tracking/uploads`;

  const send = async <T>(what: string, path: string, init: RequestInit): Promise<T> => {
    for (let attempt = 1; ; attempt++) {
      signal?.throwIfAborted();
      let res: Response;
      try {
        res = await doFetch(path, { ...init, signal });
      } catch (error) {
        if (signal?.aborted || attempt >= ATTEMPTS) {
          throw signal?.aborted ? error : new TrackingUploadError(`Could not send ${what}: the connection failed`);
        }
        continue;
      }
      if (res.ok) return (res.status === 204 ? undefined : await res.json()) as T;
      if (res.status >= 500 && attempt < ATTEMPTS) continue;
      if (res.status === 413) {
        throw new TrackingUploadError(
          `The server refused ${what} as too large (the limit is ${formatMb(MAX_UPLOAD_PART_BYTES)} per request)`,
        );
      }
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      throw new TrackingUploadError(data.error ?? `Sending ${what} failed (${res.status})`);
    }
  };

  onProgress?.({ stage: "header" });
  const { uploadId } = await send<{ uploadId: string }>("header.json", base, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: headerText,
  });
  try {
    const total = job.chunks.length;
    let done = 0;
    onProgress?.({ stage: "chunks", done, total });
    const queue = [...job.chunks];
    // The first failure stops new requests; the ones in flight settle before the upload is discarded.
    let failure: { error: unknown } | null = null;
    const worker = async () => {
      for (let next = queue.shift(); next && !failure; next = queue.shift()) {
        try {
          await send(chunkFileName(next.index), `${base}/${uploadId}/chunks/${next.index}`, {
            method: "PUT",
            headers: { "Content-Type": "application/gzip" },
            body: next.file.file,
          });
          onProgress?.({ stage: "chunks", done: ++done, total });
        } catch (error) {
          failure ??= { error };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL_CHUNKS, total) }, worker));
    if (failure) throw (failure as { error: unknown }).error;
    onProgress?.({ stage: "saving", total });
    const { run } = await send<{ run: TrackingRunInfo }>("the finished upload", `${base}/${uploadId}`, { method: "POST" });
    return run;
  } catch (error) {
    // Best effort: the server also discards uploads left for a day, or replaced by a newer one.
    void doFetch(`${base}/${uploadId}`, { method: "DELETE" }).catch(() => undefined);
    throw error;
  }
}
