import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import type { TrackingSource } from "@/tracking/import";

export type Box = [number, number, number, number];

export interface RunDet {
  track_id: number;
  box: Box;
}

const DIR = new URL("../../tracker/tests/fixtures/schema/real-run/", import.meta.url);

/**
 * A made-up tracking result of job `jobId` in one chunk: a frame every 1/fps s from 0 to `seconds` (file time, to
 * the millisecond as the tracker writes it) holding the boxes `dets` gives for its time. The header is the real
 * run's with these tracks: `offField` ones tagged by the tracker as off the field, `theirShirt` ones in the
 * other shirt colour.
 */
export function syntheticRun(
  jobId: string,
  dets: (t: number) => RunDet[],
  { seconds = 15, fps = 15, offField = [], theirShirt = [], sceneCuts = [] }: { seconds?: number; fps?: number; offField?: number[]; theirShirt?: number[]; sceneCuts?: number[] } = {},
): TrackingSource {
  const frames = Array.from({ length: Math.round(seconds * fps) + 1 }, (_, k) => {
    const t = Math.round((k / fps) * 1000) / 1000;
    return { i: k, t, dets: dets(t).map((d) => ({ ...d, conf: 0.9 })) };
  });
  const seen = new Map<number, { first: number; last: number; frames: number }>();
  for (const f of frames)
    for (const d of f.dets) {
      const s = seen.get(d.track_id);
      if (s) {
        s.last = f.t;
        s.frames++;
      } else seen.set(d.track_id, { first: f.t, last: f.t, frames: 1 });
    }
  const header = JSON.parse(readFileSync(new URL("header.json", DIR), "utf8"));
  header.job.id = jobId;
  header.scene_cuts = sceneCuts;
  header.tracks = [...seen].map(([id, s]) => ({
    track_id: id,
    first_t: s.first,
    last_t: s.last,
    frames: s.frames,
    mean_conf: 0.9,
    team: theirShirt.includes(id)
      ? { label: "B", color_rgb: [200, 40, 40], confidence: 0.7, estimate: true }
      : { label: "A", color_rgb: [40, 40, 200], confidence: 0.7, estimate: true },
    ...(offField.includes(id) ? { off_field: { reason: "crowd" } } : {}),
  }));
  const end = Math.floor(seconds) + 1;
  header.chunks.items = [{ index: 0, start_t: 0, end_t: end, frames: frames.length, dets: frames.reduce((n, f) => n + f.dets.length, 0) }];
  const chunk = { schema: "film-room.tracking.chunk", schema_version: 1, job_id: jobId, index: 0, start_t: 0, end_t: end, frames };
  return { header: async () => header, chunk: async () => gzipSync(JSON.stringify(chunk)) };
}
