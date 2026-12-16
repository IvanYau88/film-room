/**
 * Field chunks: what the field routes keep per stored chunk of frames, so a request reads the stretch it shows
 * and not the film around it (README "Field mapping", "What a request reads").
 *
 * Carrying the anchors (`carryAnchors`) needs every frame up to the carry limit either side of a window, and
 * judging who is in play (`in-play.ts`) needs more film around that. A field chunk holds the two answers for
 * one stored chunk: each frame's mapping, and each box's code against the lines (`FOOT`), which is all
 * `inPlayFromFeet` reads. It is stored under a key made of everything it was worked out from (`chunkKey`), so
 * a changed anchor is another key and the old chunk is never read again. Hidden tracks, names and teams are not
 * in it: they are applied when an answer is put together.
 *
 * A stored mapping is the one carrying through the whole film gives. A window read the old way gets the one a
 * stretch padded by the carry limit gives, which is the same except where the padding's edge cuts a shot next
 * to an anchor, or where frames are unevenly spaced (the slack an anchor is allowed around a shot then depends
 * on which frames were read). `clearOfAnchors` and `RunTimeline.regular` rule those out; where they do not
 * hold the window is read the old way (`field-load.ts`). `field-cache.test.ts` checks the two agree.
 */
import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { anchorField, carryAnchors, chainBreaks, DEFAULT_MAX_CARRY_SEC, type CarryOptions, type FieldAnchor, type FrameMapping, type Mat3 } from "./field";
import {
  DEEP_M,
  DEEP_SEC,
  DEEP_WINDOW_SEC,
  feetInPlay,
  FOOT,
  frameFeet,
  IN_PLAY_MARGIN_M,
  inPlayFromFeet,
  MAX_EXCURSION_M,
  MAX_ON_FIELD,
  OFF_FIELD_MIN_FRAMES,
  OFF_FIELD_SHARE,
  offFieldTracks,
  STEP_OUT_SEC,
  type FrameFeet,
} from "./in-play";
import type { TrackingFrame } from "./schema";

/** One stored chunk of a run with its frames. */
export interface ChunkFrames {
  index: number;
  startT: number;
  endT: number;
  frames: TrackingFrame[];
}

/** One part of a stored chunk's field chunk as the database holds it: null key and data where none is stored. */
export interface StoredFieldChunk {
  index: number;
  startT: number;
  endT: number;
  key: string | null;
  data: Buffer | null;
}

/**
 * Frames in a shot's unbroken stretch at most this far apart keep `carryAnchors`' slack around a stretch at
 * its floor of 0.2 s whichever of its frames are read. Under 0.2 by enough that rounding cannot reach it.
 */
export const REGULAR_MAX_GAP_SEC = 0.19;

/**
 * An anchor this close to the edge of the stretch that was read can map a frame differently than it does in the
 * whole film: within the 0.2 s slack of a frame less than `REGULAR_MAX_GAP_SEC` inside the edge, and some to spare.
 */
export const FIELD_GUARD_SEC = 0.5;

/** No anchor farther than this from a chunk's window reaches a frame in it. */
const REACH_SEC = DEFAULT_MAX_CARRY_SEC + FIELD_GUARD_SEC;

/** What decides whether a run's field chunks can be used: its frames never change, but the code reading them can. */
export interface RunTimeline {
  /**
   * Every frame is later than the one before and inside its chunk's window, and frames in a shot's unbroken
   * stretch are at most `REGULAR_MAX_GAP_SEC` apart.
   */
  regular: boolean;
  /** The `fieldSignature` of the code that read it: under other code the frames are read again. */
  signature: string;
}

/** Reads a run's chunks in order, one at a time, for its `RunTimeline`. */
export function timelineScan(options: Pick<CarryOptions, "sceneCuts" | "assumeStill">): { add(chunk: Omit<ChunkFrames, "index">): void; done(): RunTimeline } {
  let prev: TrackingFrame | null = null;
  let regular = true;
  return {
    add({ startT, endT, frames }) {
      for (const frame of frames) {
        if (!(frame.t >= startT && frame.t < endT)) regular = false;
        if (prev) {
          if (!(frame.t > prev.t)) regular = false;
          else if (!chainBreaks(prev, frame, options) && !(frame.t - prev.t <= REGULAR_MAX_GAP_SEC)) regular = false;
        }
        prev = frame;
      }
    },
    done: () => ({ regular, signature: fieldSignature() }),
  };
}

/** The stretch `carryAnchors` is given for a window: the carry limit either side, never before the film starts. */
export function paddedWindow(fromT: number, toT: number): [number, number] {
  return [Math.max(0, fromT - DEFAULT_MAX_CARRY_SEC), toT + DEFAULT_MAX_CARRY_SEC];
}

/**
 * Whether no anchor sits at an edge of the stretch [startT, endT] that frames were read for: then, in a regular
 * run, carrying through that stretch maps every frame at least the carry limit inside it as carrying through
 * the whole film does. A stretch from 0 has no edge at its start.
 */
export function clearOfAnchors(anchors: readonly FieldAnchor[], startT: number, endT: number): boolean {
  return anchors.every(
    (a) => Number.isFinite(a.t) && (startT <= 0 || Math.abs(a.t - startT) > FIELD_GUARD_SEC) && Math.abs(a.t - endT) > FIELD_GUARD_SEC,
  );
}

/** The stretch to read to work out [fromT, toT]'s field chunks: padded, and widened until no anchor is at an edge. */
export function clearPaddedWindow(anchors: readonly FieldAnchor[], fromT: number, toT: number): [number, number] {
  let [startT, endT] = paddedWindow(fromT, toT);
  while (startT > 0 && !clearOfAnchors(anchors, startT, Infinity)) startT = Math.max(0, startT - 2 * FIELD_GUARD_SEC);
  while (!clearOfAnchors(anchors, 0, endT)) endT += 2 * FIELD_GUARD_SEC;
  return [startT, endT];
}

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);

/** Bumped when the packed layout changes. */
const FORMAT = 1;

let signature: string | null = null;

/**
 * What every key starts from: the layout, the numbers the answers depend on, and what this code makes of a
 * small fixed film. A change to how anchors are carried or people are judged changes it, so chunks stored by
 * other code are worked out again rather than trusted.
 */
export function fieldSignature(): string {
  signature ??= digest([FORMAT, DEFAULT_MAX_CARRY_SEC, FIELD_GUARD_SEC, REGULAR_MAX_GAP_SEC, IN_PLAY_MARGIN_M, MAX_EXCURSION_M, DEEP_M, probe()]);
  return signature;
}

/** Everything about an anchor that decides a mapping, as a key reads it. */
const anchorFacts = (a: FieldAnchor) => [a.id, a.t, a.field, a.size ?? null, a.points, a.homography ?? null, anchorField(a)];

/**
 * The key of a chunk's field chunk under these anchors (accepted ones, in the order they are carried in), or
 * null when none reaches it: nothing in the chunk is mapped, and nothing is stored for it.
 */
export function chunkKey(anchors: readonly FieldAnchor[], startT: number, endT: number): string | null {
  const near = anchorsNear(anchors, startT, endT);
  return near.length ? digest([fieldSignature(), near.map(anchorFacts)]) : null;
}

/** The anchors that can reach a frame between startT and endT. */
function anchorsNear<A extends Pick<FieldAnchor, "t">>(anchors: readonly A[], startT: number, endT: number): A[] {
  return anchors.filter((a) => a.t >= startT - REACH_SEC && a.t <= endT + REACH_SEC);
}

/** A key for an answer worked out from every anchor of the run and `rest`. */
export function runKey(anchors: readonly FieldAnchor[], rest: unknown): string {
  return digest([fieldSignature(), anchors.map(anchorFacts), rest]);
}

let judging: string | null = null;

/**
 * What a stored judging of the whole film (`loadOffField`) also depends on: the rules for who is in play and who
 * is off the field, as their numbers and what this code makes of a few made-up frames, so an answer stored under
 * other rules is worked out again.
 */
export function judgingSignature(): string {
  judging ??= digest([STEP_OUT_SEC, DEEP_SEC, DEEP_WINDOW_SEC, MAX_ON_FIELD, OFF_FIELD_MIN_FRAMES, OFF_FIELD_SHARE, judgingProbe()]);
  return judging;
}

/** One stored chunk's field chunk: an entry per frame, in the chunk's order. */
export interface FieldChunk {
  index: number;
  times: ArrayLike<number>;
  mappings: (FrameMapping | null)[];
  /** Null where the frame has no mapping. */
  feet: (FrameFeet | null)[];
}

/**
 * The field chunks of the stored chunks lying wholly inside `inner`, from the chunks overlapping `read`: the
 * frames in `read` are carried through together. `read` must reach the carry limit past `inner` on both sides
 * and be clear of anchors at its edges (`clearPaddedWindow`), in a regular run. Chunks no anchor reaches are
 * left out.
 */
export function deriveChunks(
  chunks: readonly ChunkFrames[],
  anchors: FieldAnchor[],
  options: Pick<CarryOptions, "sceneCuts" | "assumeStill">,
  read: readonly [number, number],
  inner: readonly [number, number],
): (FieldChunk & Pick<ChunkFrames, "startT" | "endT">)[] {
  const frames: TrackingFrame[] = [];
  const first = new Map<number, number>();
  for (const chunk of chunks) {
    first.set(chunk.index, frames.length);
    for (const f of chunk.frames) if (f.t >= read[0] && f.t <= read[1]) frames.push(f);
  }
  const mappings = carryAnchors(frames, anchors, options);
  const fields = new Map(anchors.map((a) => [a.id, anchorField(a)]));
  const out: ReturnType<typeof deriveChunks> = [];
  for (const chunk of chunks) {
    if (chunk.startT < inner[0] || chunk.endT > inner[1] || !anchorsNear(anchors, chunk.startT, chunk.endT).length) continue;
    const at = first.get(chunk.index)!;
    const own = mappings.slice(at, at + chunk.frames.length);
    out.push({
      index: chunk.index,
      startT: chunk.startT,
      endT: chunk.endT,
      times: chunk.frames.map((f) => f.t),
      mappings: own,
      feet: own.map((m, j) => {
        const field = m && fields.get(m.anchorId);
        return m && field ? frameFeet(chunk.frames[j]!, m, field) : null;
      }),
    });
  }
  return out;
}

// ---- packing ----

const NONE = 0xffff;

/** Bytes written one after another, little-endian. */
class Writer {
  private parts: Buffer[] = [];
  u16(v: number) {
    const b = Buffer.alloc(2);
    b.writeUInt16LE(v);
    this.parts.push(b);
  }
  u32(v: number) {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(v);
    this.parts.push(b);
  }
  bytes(b: Uint8Array) {
    this.parts.push(Buffer.from(b.buffer, b.byteOffset, b.byteLength));
  }
  f64s(values: ArrayLike<number>) {
    this.bytes(new Uint8Array(Float64Array.from(values).buffer));
  }
  u32s(values: ArrayLike<number>) {
    this.bytes(new Uint8Array(Uint32Array.from(values).buffer));
  }
  text(s: string) {
    const b = Buffer.from(s, "utf8");
    this.u16(b.length);
    this.parts.push(b);
  }
  done(): Buffer {
    return gzipSync(Buffer.concat(this.parts));
  }
}

class Reader {
  private at = 0;
  private readonly data: Buffer;
  constructor(packed: Buffer) {
    this.data = gunzipSync(packed);
  }
  u16(): number {
    this.at += 2;
    return this.data.readUInt16LE(this.at - 2);
  }
  u32(): number {
    this.at += 4;
    return this.data.readUInt32LE(this.at - 4);
  }
  /** A copy, so the numbers are aligned whatever the offset. */
  private take(bytes: number): ArrayBuffer {
    this.at += bytes;
    return this.data.buffer.slice(this.data.byteOffset + this.at - bytes, this.data.byteOffset + this.at) as ArrayBuffer;
  }
  bytes(n: number): Uint8Array {
    return new Uint8Array(this.take(n));
  }
  f64s(n: number): Float64Array {
    return new Float64Array(this.take(8 * n));
  }
  u32s(n: number): Uint32Array {
    return new Uint32Array(this.take(4 * n));
  }
  text(): string {
    const n = this.u16();
    this.at += n;
    return this.data.toString("utf8", this.at - n, this.at);
  }
}

/** A field chunk's mappings, packed: frame times, then each mapped frame's anchor, homography and carry. */
export function packMaps({ times, mappings }: Pick<FieldChunk, "times" | "mappings">): Buffer {
  const w = new Writer();
  const ids = [...new Set(mappings.flatMap((m) => (m ? [m.anchorId] : [])))];
  w.u32(times.length);
  w.f64s(times);
  w.u16(ids.length);
  for (const id of ids) w.text(id);
  for (const m of mappings) w.u16(m ? ids.indexOf(m.anchorId) : NONE);
  for (const m of mappings) if (m) w.f64s([...m.homography, m.carrySec]);
  return w.done();
}

export function unpackMaps(packed: Buffer): Pick<FieldChunk, "times" | "mappings"> {
  const r = new Reader(packed);
  const n = r.u32();
  const times = r.f64s(n);
  const ids = Array.from({ length: r.u16() }, () => r.text());
  const which = Array.from({ length: n }, () => r.u16());
  const mappings = which.map((k): FrameMapping | null => {
    if (k === NONE) return null;
    const v = r.f64s(10);
    return { homography: Array.from(v.subarray(0, 9)) as Mat3, anchorId: ids[k]!, carrySec: v[9]! };
  });
  return { times, mappings };
}

/** A field chunk's codes, packed: frame times, then each mapped frame's track ids and codes. */
export function packFeet({ times, feet }: Pick<FieldChunk, "times" | "feet">): Buffer {
  const w = new Writer();
  w.u32(times.length);
  w.f64s(times);
  for (const f of feet) w.u16(f ? f.ids.length : NONE);
  for (const f of feet) {
    if (!f) continue;
    w.u32s(f.ids);
    w.bytes(Uint8Array.from(f.codes));
  }
  return w.done();
}

export function unpackFeet(packed: Buffer): Pick<FieldChunk, "times" | "feet"> {
  const r = new Reader(packed);
  const n = r.u32();
  const times = r.f64s(n);
  const counts = Array.from({ length: n }, () => r.u16());
  const feet = counts.map((count, k): FrameFeet | null => (count === NONE ? null : { t: times[k]!, ids: r.u32s(count), codes: r.bytes(count) }));
  return { times, feet };
}

// ---- the probe ----

/**
 * What this code makes of a few frames: carried forward and back from two anchors that get blended, across a
 * frame of unknown motion and a scene cut, with boxes inside, on and well outside the lines.
 */
function probe(): string {
  const frames: TrackingFrame[] = Array.from({ length: 24 }, (_, k) => ({
    i: k,
    t: k / 8,
    cam: k === 0 || k === 15 ? null : [1.001, 0.0002, 0.003 * Math.sin(k), -0.0001, 0.999, 0.002, 0.00001 * k, -0.00002],
    dets: [0.02, 0.31, 0.52, 0.77, 0.98].map((x, n) => ({ track_id: n + 1, box: [x * 0.96, 0.1 + 0.17 * n, 0.02, 0.07], conf: 0.9 })),
  }));
  const anchors: FieldAnchor[] = [
    { id: "a", t: 0.25, field: "wfdf", points: [], homography: [110, 2, -5, 1, 45, -4, 0.01, 0.05, 1] },
    { id: "b", t: 1.5, field: "wfdf", points: [], homography: [111, 2.2, -5.2, 1.1, 45.3, -4.1, 0.011, 0.049, 1] },
    {
      id: "c",
      t: 2.5,
      field: "usau",
      points: [
        { landmark: "A-back-1", image: [0.1, 0.2] },
        { landmark: "A-back-2", image: [0.08, 0.8] },
        { landmark: "B-back-1", image: [0.9, 0.22] },
        { landmark: "B-back-2", image: [0.93, 0.78] },
      ],
    },
  ];
  const chunks = [{ index: 0, startT: 0, endT: 3, frames }];
  return digest(
    deriveChunks(chunks, anchors, { sceneCuts: [2.2] }, [0, 3], [0, 3]).map((c) => [c.mappings, c.feet.map((f) => f && [Array.from(f.ids), Array.from(f.codes)])]),
  );
}

/**
 * Who this code finds in play and off the field over 24 s of codes in two shots: more people on the field than
 * there are places, a step out and back, someone walking the line, the sideline, a hidden track, frames unmapped.
 */
function judgingProbe(): unknown {
  const deep = FOOT.mapped | FOOT.inside | FOOT.near | FOOT.reach | FOOT.deep;
  const inside = FOOT.mapped | FOOT.inside | FOOT.near | FOOT.reach;
  const near = FOOT.mapped | FOOT.near | FOOT.reach;
  const reach = FOOT.mapped | FOOT.reach;
  const code = (id: number, k: number): number => {
    if (id <= 12) return deep;
    if (id === 13) return k % 50 < 20 ? reach : deep;
    if (id === 14) return k % 80 < 45 ? near : inside;
    if (id === 15) return k < 120 ? deep : FOOT.mapped;
    if (id === 16) return k >= 60 ? deep : near;
    if (id === 17) return near;
    return k % 7 ? FOOT.mapped : 0;
  };
  const ids = Array.from({ length: 18 }, (_, n) => n + 1);
  const frames = Array.from({ length: 240 }, (_, k): FrameFeet | null => (k % 37 === 36 ? null : { t: k / 10, ids, codes: ids.map((id) => code(id, k)) }));
  const inPlay = inPlayFromFeet(frames, { hidden: new Set([2]), sceneCuts: [12] });
  const off = offFieldTracks(
    feetInPlay(
      frames.map((f) => f?.ids ?? []),
      inPlay,
    ),
  );
  return [inPlay.map((s) => s && [...s]), [...off]];
}
