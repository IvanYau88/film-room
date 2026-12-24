/**
 * Packed frames: what the app reads of a stored chunk on almost every request, kept beside the worker's own gzipped
 * JSON (`tracking_chunks`) in a form that opens about ten times faster and is a fraction of the size. In two parts,
 * because carrying the field mapping through a shot takes minutes of the camera's motion for a few seconds of boxes:
 * - `motion`: each frame's time and camera motion;
 * - `boxes`: each frame's people, their track, box and whether it was filled in.
 * Detector confidence and outlines stay in the JSON. Every number comes back exactly as the JSON has it. Packing
 * copies and never works anything out, so a packed chunk never goes stale: only a new `FORMAT` replaces it.
 */
import { gunzipSync, gzipSync } from "node:zlib";
import type { TrackingFrame } from "./schema";

export interface PackedChunk {
  motion: Buffer;
  boxes: Buffer;
}

/** First byte of each part. Bump it whenever the layout or what is kept changes: chunks packed before are packed again. */
const FORMAT = 1;

/** Whether this code can read a stored part. */
export const isPacked = (part: Uint8Array | null): part is Uint8Array => part?.[0] === FORMAT;

/** The worker rounds times to a millisecond, boxes to 1/10,000 of the picture and motion to nine decimals. */
const TIME = 1e3;
const BOX = 1e4;
const CAM = 1e9;

/** For each number of a column, the earlier one it is written as a change from; -1 for none. */
type Before = (k: number) => number;
const none: Before = () => -1;
const oneBack: Before = (k) => k - 1;

/** Each box's place in the list of the same track's box before it: people move little from frame to frame. */
function sameTrack(ids: ArrayLike<number>): Before {
  const last = new Map<number, number>();
  const before = new Int32Array(ids.length);
  for (let k = 0; k < ids.length; k++) {
    before[k] = last.get(ids[k]!) ?? -1;
    last.set(ids[k]!, k);
  }
  return (k) => before[k]!;
}

class Writer {
  private parts: Uint8Array[] = [];
  bytes(values: readonly number[]) {
    this.parts.push(Uint8Array.from(values));
  }
  /** Changes in whole steps of 1/scale where that gives every number back exactly, otherwise the numbers themselves. */
  column(raw: readonly number[], scale: number, before: Before) {
    // The worker writes -0.0 for tiny negatives, which the stored JSON has as 0.
    const values = raw.map((v) => v + 0);
    const steps = values.map((v) => Math.round(v * scale) + 0);
    const changes = steps.map((s, k) => s - (steps[before(k)] ?? 0));
    const exact = values.every((v, k) => Object.is(steps[k]! / scale, v) && (changes[k]! | 0) === changes[k]);
    this.bytes([exact ? 1 : 0]);
    this.parts.push(new Uint8Array((exact ? Int32Array.from(changes) : Float64Array.from(values)).buffer));
  }
  done(): Buffer {
    return Buffer.concat([Buffer.of(FORMAT), gzipSync(Buffer.concat(this.parts))]);
  }
}

class Reader {
  private at = 0;
  private readonly data: Buffer;
  constructor(part: Uint8Array) {
    this.data = gunzipSync(part.subarray(1));
  }
  bytes(n: number): Uint8Array {
    this.at += n;
    return this.data.subarray(this.at - n, this.at);
  }
  /** A copy, so the numbers are aligned whatever the offset. */
  private copy(n: number): ArrayBuffer {
    return new Uint8Array(this.bytes(n)).buffer;
  }
  column(n: number, scale: number, before: Before): Float64Array {
    if (!this.bytes(1)[0]) return new Float64Array(this.copy(8 * n));
    const steps = new Int32Array(this.copy(4 * n));
    const out = new Float64Array(n);
    for (let k = 0; k < n; k++) {
      const b = before(k);
      if (b >= 0) steps[k]! += steps[b]!;
      out[k] = steps[k]! / scale;
    }
    return out;
  }
}

const CAM_TERMS = [0, 1, 2, 3, 4, 5, 6, 7] as const;
const BOX_SIDES = [0, 1, 2, 3] as const;

export function packFrames(frames: readonly TrackingFrame[]): PackedChunk {
  const motion = new Writer();
  motion.column([frames.length], 1, none);
  motion.column(frames.map((f) => f.t), TIME, oneBack);
  // Not recorded, recorded as unknown (a shot's first frame), or known.
  motion.bytes(frames.map((f) => (f.cam === undefined ? 0 : f.cam === null ? 1 : 2)));
  const cams = frames.flatMap((f) => (f.cam ? [f.cam] : []));
  for (const j of CAM_TERMS) motion.column(cams.map((c) => c[j]), CAM, none);

  const boxes = new Writer();
  const dets = frames.flatMap((f) => f.dets);
  const ids = dets.map((d) => d.track_id);
  boxes.column([dets.length], 1, none);
  boxes.column(frames.map((f) => f.dets.length), 1, none);
  boxes.column(ids, 1, none);
  boxes.bytes(dets.map((d) => (d.interp ? 1 : 0)));
  const before = sameTrack(ids);
  for (const j of BOX_SIDES) boxes.column(dets.map((d) => d.box[j]), BOX, before);
  return { motion: motion.done(), boxes: boxes.done() };
}

/** A chunk's frames; without `boxes`, frames with nobody in them. */
export function unpackFrames(motion: Uint8Array, boxes: Uint8Array | null): TrackingFrame[] {
  const m = new Reader(motion);
  const count = m.column(1, 1, none)[0]!;
  const times = m.column(count, TIME, oneBack);
  const known = m.bytes(count);
  const cams = known.reduce((n, k) => n + (k === 2 ? 1 : 0), 0);
  const terms = CAM_TERMS.map(() => m.column(cams, CAM, none));
  let c = 0;
  const frames = Array.from(times, (t, k): TrackingFrame => {
    if (!known[k]) return { t, dets: [] };
    if (known[k] === 1) return { t, cam: null, dets: [] };
    const n = c++;
    return { t, cam: [terms[0]![n]!, terms[1]![n]!, terms[2]![n]!, terms[3]![n]!, terms[4]![n]!, terms[5]![n]!, terms[6]![n]!, terms[7]![n]!], dets: [] };
  });
  if (!boxes) return frames;

  const b = new Reader(boxes);
  const total = b.column(1, 1, none)[0]!;
  const counts = b.column(count, 1, none);
  const ids = b.column(total, 1, none);
  const interp = b.bytes(total);
  const before = sameTrack(ids);
  const [x, y, w, h] = BOX_SIDES.map(() => b.column(total, BOX, before)) as [Float64Array, Float64Array, Float64Array, Float64Array];
  let d = 0;
  for (const [k, frame] of frames.entries()) {
    for (const end = d + counts[k]!; d < end; d++) {
      const box: [number, number, number, number] = [x[d]!, y[d]!, w[d]!, h[d]!];
      frame.dets.push(interp[d] ? { track_id: ids[d]!, box, interp: true } : { track_id: ids[d]!, box });
    }
  }
  return frames;
}
