import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { camMatrix, IDENTITY, invert, mul, apply as applyH, type Mat3 } from "./field";
import { timelineScan, type RunTimeline } from "./field-cache";
import type { Box, TrackEnds } from "./labels";
import { trailingVelocity } from "./links";
import {
  APPEARANCE_METHOD,
  REID_CLIP_METHOD,
  REID_CLIP_VERSION,
  REID_METHOD,
  REID_VERSION,
  APPEARANCE_VERSION,
  parseTrackingChunk,
  parseTrackingHeader,
  TrackingSchemaError,
  type TrackingChunk,
  type TrackingFrame,
  type TrackingHeader,
} from "./schema";
import { chunkFileName } from "./upload";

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
  /** Tracks the tracker tagged as off the field: they start hidden, like a coach's "Not a player". */
  hiddenTracks: number[];
  header: Record<string, unknown>;
  chunks: PreparedChunk[];
  /** Each track's thumbnail strip (JPEG), when the worker sent them. */
  thumbs: Array<{ trackId: number; data: Buffer }>;
  /** What the field routes need to know about the frames (`field-cache.ts`), read while every chunk is open. */
  timeline: RunTimeline;
}

/**
 * Most a chunk may unpack to. Real chunks (10 s of boxes and thumbnails) unpack to under 1 MB; a part may be
 * 4 MB packed, and gzip can pack a thousand to one, so without a cap one upload could unpack to gigabytes and
 * take the server down.
 */
export const MAX_CHUNK_UNPACKED_BYTES = 64 * 1024 * 1024;

export class TrackingImportError extends Error {
  name = "TrackingImportError";
}

/**
 * Read and check a whole result, one chunk at a time, keeping each chunk gzipped. Every chunk is
 * validated against the header (schema v1, known track ids, frames inside the chunk's window), and each
 * track's first and last box is recorded for break suggestions, with how it looks when the worker read
 * that with an appearance method this app knows.
 */
export async function prepareRun(source: TrackingSource): Promise<PreparedRun> {
  const header: TrackingHeader = parseTrackingHeader(await source.header());
  const team = new Map(header.tracks.map((t) => [t.track_id, t.team?.label ?? null]));
  const method = header.pipeline.appearance;
  const known =
    (method?.method === APPEARANCE_METHOD && method.version === APPEARANCE_VERSION) ||
    (method?.method === REID_METHOD && method.version === REID_VERSION) ||
    (method?.method === REID_CLIP_METHOD && method.version === REID_CLIP_VERSION);
  const looks = new Map(known ? header.tracks.map((t) => [t.track_id, t.appearance ?? null]) : []);
  const offField = new Map(header.tracks.flatMap((t) => (t.off_field ? [[t.track_id, t.off_field.reason] as const] : [])));
  const jersey = new Map(header.tracks.flatMap((t) => (t.jersey ? [[t.track_id, t.jersey.votes] as const] : [])));
  const thumbs: PreparedRun["thumbs"] = [];
  const ends = new Map<number, TrackEnds>();
  const tails = new Map<number, Array<[number, number, number]>>();
  const refTails = new Map<number, Array<[number, number, number]>>();
  const camera = header.pipeline.camera_motion ? newShotChain(header.scene_cuts ?? []) : null;
  // As the stored run reads it (`cameraMotion` in repo.ts), so the field loaders carry with the options checked here.
  const timeline = timelineScan({ sceneCuts: header.scene_cuts ?? [], assumeStill: header.pipeline.camera_motion === undefined });
  const chunks: PreparedChunk[] = [];
  for (const item of header.chunks.items) {
    // Errors name the chunk's file, as the coach sees it in the job's result folder.
    const file = chunkFileName(item.index);
    const data = await source.chunk(item.index);
    let unpacked: Buffer;
    try {
      unpacked = gunzipSync(data, { maxOutputLength: MAX_CHUNK_UNPACKED_BYTES });
    } catch (error) {
      if (error instanceof RangeError || (error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE")
        throw new TrackingImportError(`${file} unpacks to more than ${MAX_CHUNK_UNPACKED_BYTES / 1024 / 1024} MB`);
      throw new TrackingImportError(`${file} is not gzipped JSON`);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(unpacked.toString("utf8"));
    } catch {
      throw new TrackingImportError(`${file} is not gzipped JSON`);
    }
    let chunk: TrackingChunk;
    try {
      chunk = parseTrackingChunk(raw, header);
    } catch (error) {
      if (error instanceof TrackingSchemaError) throw new TrackingSchemaError(`${file}: ${error.message}`);
      throw error;
    }
    if (chunk.index !== item.index) throw new TrackingImportError(`${file} holds chunk ${chunk.index} instead`);
    for (const frame of chunk.frames) noteEnds(ends, tails, frame, team, camera, refTails);
    timeline.add({ startT: item.start_t, endT: item.end_t, frames: chunk.frames });
    for (const thumb of chunk.thumbs ?? []) thumbs.push({ trackId: thumb.track_id, data: Buffer.from(thumb.jpeg, "base64") });
    chunks.push({
      index: item.index,
      startT: item.start_t,
      endT: item.end_t,
      data: gzipSync(JSON.stringify({ frames: chunk.frames })),
    });
  }
  for (const [trackId, tail] of tails) {
    const vel = trailingVelocity(tail);
    if (vel) ends.get(trackId)!.lastVel = vel;
  }
  for (const [trackId, tail] of refTails) {
    const e = ends.get(trackId)!;
    if (!e.lastCam) continue;
    const toLast = e.lastCam as Mat3;
    const local = tail.flatMap(([t, x, y]) => {
      const p = applyH(toLast, [x, y]);
      return p ? [[t, p[0], p[1]] as [number, number, number]] : [];
    });
    e.lastVelSteady = trailingVelocity(local);
  }
  for (const [trackId, look] of looks) {
    const e = ends.get(trackId);
    if (!e || !look) continue;
    e.look = look.vector;
    if (look.first) e.firstLook = look.first;
    if (look.last) e.lastLook = look.last;
  }
  for (const [trackId, reason] of offField) {
    const e = ends.get(trackId);
    if (e) e.offField = reason;
  }
  for (const [trackId, votes] of jersey) {
    const e = ends.get(trackId);
    if (e && Object.keys(votes).length) e.jersey = { ...votes };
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
    hiddenTracks: [...ends.values()].filter((e) => e.offField).map((e) => e.trackId).sort((a, b) => a - b),
    header: rest,
    chunks,
    thumbs,
    timeline: timeline.done(),
  };
}

/** How far back a track's end velocity looks; `trailingVelocity` uses the same window. */
const TAIL_SEC = 0.5;

/**
 * The drone's motion since the start of the current shot: `toRef` maps a point in the current frame
 * (normalized) to the shot's first frame. A scene cut or a frame whose motion is unknown starts a new shot.
 */
interface ShotChain {
  cuts: number[];
  shot: number;
  lastT: number | null;
  /** Shot's first frame -> current frame. */
  chain: Mat3;
  toRef: Mat3;
}

function newShotChain(cuts: number[]): ShotChain {
  return { cuts: [...cuts].sort((a, b) => a - b), shot: 0, lastT: null, chain: IDENTITY, toRef: IDENTITY };
}

function stepShot(c: ShotChain, frame: TrackingFrame): void {
  const cut = c.lastT !== null && c.cuts.some((x) => c.lastT! < x && x <= frame.t);
  if (c.lastT !== null && (cut || frame.cam == null)) {
    c.shot += 1;
    c.chain = IDENTITY;
  } else if (c.lastT !== null && frame.cam) {
    c.chain = mul(camMatrix(frame.cam), c.chain);
  }
  c.toRef = invert(c.chain) ?? IDENTITY;
  c.lastT = frame.t;
}

function noteEnds(
  ends: Map<number, TrackEnds>,
  tails: Map<number, Array<[number, number, number]>>,
  frame: TrackingFrame,
  team: Map<number, TrackEnds["team"]>,
  camera: ShotChain | null = null,
  refTails: Map<number, Array<[number, number, number]>> = new Map(),
) {
  if (camera) stepShot(camera, frame);
  for (const det of frame.dets) {
    const box = det.box as Box;
    const centre: [number, number] = [box[0] + box[2] / 2, box[1] + box[3] / 2];
    const e = ends.get(det.track_id);
    if (!e) {
      ends.set(det.track_id, {
        trackId: det.track_id,
        firstT: frame.t,
        lastT: frame.t,
        firstBox: box,
        lastBox: box,
        team: team.get(det.track_id) ?? null,
        ...(camera ? { firstShot: camera.shot, lastShot: camera.shot, firstCam: [...camera.chain], lastCam: [...camera.chain] } : {}),
      });
    } else if (frame.t >= e.lastT) {
      e.lastT = frame.t;
      e.lastBox = box;
      if (camera) {
        if (camera.shot !== e.lastShot) refTails.delete(det.track_id);
        e.lastShot = camera.shot;
        e.lastCam = [...camera.chain];
      }
    } else continue;
    // Frames arrive in time order, so the tail only ever grows at the end.
    const tail = tails.get(det.track_id) ?? [];
    tail.push([frame.t, centre[0], centre[1]]);
    while (tail.length > 1 && tail[0]![0] < frame.t - TAIL_SEC - 1e-9) tail.shift();
    tails.set(det.track_id, tail);
    if (camera) {
      // The tail in the shot's first frame; turned into the last frame's coordinates once the track ends.
      const ref = applyH(camera.toRef, centre);
      if (!ref) continue;
      const rt = refTails.get(det.track_id) ?? [];
      rt.push([frame.t, ref[0], ref[1]]);
      while (rt.length > 1 && rt[0]![0] < frame.t - TAIL_SEC - 1e-9) rt.shift();
      refTails.set(det.track_id, rt);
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
    chunk: (index) => readFile(join(dir, ...chunkFileName(index).split("/"))),
  };
}

/**
 * A job the coach uploaded from the browser (`upload.ts`), staged in the database: the header.json it
 * sent, and a reader for the chunks it sent (null for one that never arrived).
 */
export function uploadSource(header: unknown, readStagedChunk: (index: number) => Promise<Buffer | null>): TrackingSource {
  return {
    header: async () => header,
    chunk: async (index) => {
      const data = await readStagedChunk(index);
      if (!data) throw new TrackingImportError(`${chunkFileName(index)} was not uploaded`);
      return data;
    },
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
