import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import type { Box, TrackEnds } from "./labels";
import { parseTrackingChunk, parseTrackingHeader, type TrackingFrame, type TrackingHeader } from "./schema";

/** Where a tracking result comes from: the worker's header and its chunks, one at a time. */
export interface TrackingSource {
  header(): Promise<unknown>;
  /** The chunk file as stored: gzipped JSON. */
  chunk(index: number): Promise<Buffer>;
}

export interface PreparedChunk {
  index: number;
  startT: number;
  endT: number;
  /** Gzipped `{ frames }`. */
  data: Buffer;
}

export interface PreparedRun {
  jobId: string;
  sourceName: string;
  youtubeOffsetSec: number;
  width: number;
  height: number;
  processFps: number;
  durationSec: number;
  sceneCuts: number[];
  tracks: TrackEnds[];
  header: Record<string, unknown>;
  chunks: PreparedChunk[];
}

export class TrackingImportError extends Error {
  name = "TrackingImportError";
}

/**
 * Read and check a whole result, one chunk at a time, keeping each chunk gzipped. Every chunk is
 * validated against the header (schema v1, known track ids, frames inside the chunk's window), and each
 * track's first and last box is recorded for break suggestions.
 */
export async function prepareRun(source: TrackingSource): Promise<PreparedRun> {
  const header: TrackingHeader = parseTrackingHeader(await source.header());
  const team = new Map(header.tracks.map((t) => [t.track_id, t.team?.label ?? null]));
  const ends = new Map<number, TrackEnds>();
  const chunks: PreparedChunk[] = [];
  for (const item of header.chunks.items) {
    let raw: unknown;
    try {
      raw = JSON.parse(gunzipSync(await source.chunk(item.index)).toString("utf8"));
    } catch (error) {
      if (error instanceof TrackingImportError) throw error;
      throw new TrackingImportError(`Chunk ${item.index} is not gzipped JSON`);
    }
    const chunk = parseTrackingChunk(raw, header);
    if (chunk.index !== item.index) throw new TrackingImportError(`Chunk ${item.index} says it is chunk ${chunk.index}`);
    for (const frame of chunk.frames) noteEnds(ends, frame, team);
    chunks.push({
      index: item.index,
      startT: item.start_t,
      endT: item.end_t,
      data: gzipSync(JSON.stringify({ frames: chunk.frames })),
    });
  }
  const rest: Record<string, unknown> = { ...header };
  delete rest.chunks;
  return {
    jobId: header.job.id,
    sourceName: header.video.source_name,
    youtubeOffsetSec: header.sync.youtube_offset_sec,
    width: header.video.width,
    height: header.video.height,
    processFps: header.pipeline.process_fps,
    durationSec: header.video.duration_sec,
    sceneCuts: header.scene_cuts ?? [],
    tracks: [...ends.values()].sort((a, b) => a.trackId - b.trackId),
    header: rest,
    chunks,
  };
}

function noteEnds(ends: Map<number, TrackEnds>, frame: TrackingFrame, team: Map<number, TrackEnds["team"]>) {
  for (const det of frame.dets) {
    const box = det.box as Box;
    const e = ends.get(det.track_id);
    if (!e) {
      ends.set(det.track_id, {
        trackId: det.track_id,
        firstT: frame.t,
        lastT: frame.t,
        firstBox: box,
        lastBox: box,
        team: team.get(det.track_id) ?? null,
      });
    } else if (frame.t >= e.lastT) {
      e.lastT = frame.t;
      e.lastBox = box;
    }
  }
}

/** Frames of one stored chunk. */
export function readChunk(data: Buffer): TrackingFrame[] {
  return (JSON.parse(gunzipSync(data).toString("utf8")) as { frames: TrackingFrame[] }).frames;
}

/** A finished job's folder on disk: header.json and chunks/NNNN.json.gz. */
export function directorySource(dir: string): TrackingSource {
  return {
    header: async () => JSON.parse(await readFile(join(dir, "header.json"), "utf8")),
    chunk: (index) => readFile(join(dir, "chunks", `${String(index).padStart(4, "0")}.json.gz`)),
  };
}

/** A succeeded job on the tracker service (`tracker serve`), fetched with its bearer token. */
export function trackerJobSource(baseUrl: string, token: string, jobId: string): TrackingSource {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(jobId)) throw new TrackingImportError("That is not a tracker job id");
  const get = async (path: string): Promise<Response> => {
    let res: Response;
    try {
      res = await fetch(`${baseUrl}/v1/jobs/${jobId}/result${path}`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
    } catch {
      throw new TrackingImportError(`Could not reach the tracker at ${baseUrl}`);
    }
    if (res.status === 404) throw new TrackingImportError(`The tracker has no job ${jobId}`);
    if (res.status === 409) throw new TrackingImportError(`Job ${jobId} has not finished yet`);
    if (res.status === 401) throw new TrackingImportError("The tracker refused the token (TRACKER_API_TOKEN)");
    if (!res.ok) throw new TrackingImportError(`The tracker answered ${res.status} for job ${jobId}`);
    return res;
  };
  return {
    header: async () => (await get("/header")).json(),
    chunk: async (index) => Buffer.from(await (await get(`/chunks/${index}`)).arrayBuffer()),
  };
}
