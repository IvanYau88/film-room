import { readFileSync } from "node:fs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { readChunk } from "./import";
import { isPacked, packFrames, unpackFrames } from "./packed-frames";
import type { TrackingFrame } from "./schema";

/** What packing keeps of a frame, with its numbers as the stored JSON has them (-0 is written 0). */
const kept = (frames: readonly TrackingFrame[]): TrackingFrame[] =>
  (JSON.parse(JSON.stringify(frames)) as TrackingFrame[]).map(({ t, cam, dets }) => ({
    t,
    ...(cam === undefined ? {} : { cam }),
    dets: dets.map(({ track_id, box, interp }) => (interp ? { track_id, box, interp } : { track_id, box })),
  }));

const rounded = (scale: number, max: number) => fc.integer({ min: -max * scale, max: max * scale }).map((v) => v / scale + 0);
/** Numbers as the worker rounds them, and numbers it never writes: more decimals, negative zero, huge ones. */
const numbers = (scale: number, max: number) => fc.oneof({ arbitrary: rounded(scale, max), weight: 30 }, fc.double({ noNaN: true, noDefaultInfinity: true }), fc.constant(-0));

const frame = (odd: boolean): fc.Arbitrary<TrackingFrame> => {
  const n = (scale: number, max: number) => (odd ? numbers(scale, max) : rounded(scale, max));
  const cam = fc.tuple(n(1e9, 2), n(1e9, 2), n(1e9, 2), n(1e9, 2), n(1e9, 2), n(1e9, 2), n(1e9, 2), n(1e9, 2));
  const det = fc.record(
    { track_id: fc.integer({ min: 1, max: 40 }), box: fc.tuple(n(1e4, 1), n(1e4, 1), n(1e4, 1), n(1e4, 1)), conf: fc.constant(0.9), interp: fc.constant(true as const), outline: fc.constant("AAAA") },
    { requiredKeys: ["track_id", "box"] },
  );
  return fc.record({ i: fc.nat(), t: n(1e3, 10_000), cam: fc.option(cam), dets: fc.array(det, { maxLength: 25 }) }, { requiredKeys: ["t", "dets"] });
};

describe("packed frames", () => {
  it("give back every time, motion, track and box exactly, and motion alone without the people", () => {
    fc.assert(
      fc.property(fc.boolean().chain((odd) => fc.array(frame(odd), { maxLength: 60 })), (frames) => {
        const { motion, boxes } = packFrames(frames);
        // Packed at import or later from the stored JSON, a chunk is the same bytes.
        expect(packFrames(kept(frames))).toEqual({ motion, boxes });
        expect(unpackFrames(motion, boxes)).toStrictEqual(kept(frames));
        expect(unpackFrames(motion, null)).toStrictEqual(kept(frames).map((f) => ({ ...f, dets: [] })));
      }),
      { numRuns: 200 },
    );
  });

  it("take under half the room of the worker's JSON on a real chunk", () => {
    const data = readFileSync(new URL("../../tracker/tests/fixtures/schema/real-run/0000.json.gz", import.meta.url));
    const frames = readChunk(data);
    const { motion, boxes } = packFrames(frames);
    expect(unpackFrames(motion, boxes)).toStrictEqual(kept(frames));
    expect(motion.length + boxes.length).toBeLessThan(data.length / 2);
  });

  it("reads what is already stored: a chunk packed in this format must keep opening the same", () => {
    // Stored by format 1. If this fails, the layout changed: bump FORMAT, and pack these frames again here.
    const motion = Buffer.from("AR+LCAAAAAAAAApjZGFgYGA8oM7J4MzAwODEwACmGZkYmBgd1syxZjg1y5pR4eL//wwgIJx4+LJ2aqZ9KBhctWd8wQwWZ2A0ODcDorah+iFYLSMjA1Tq+X+IbgBcRW+JagAAAA==", "base64");
    const boxes = Buffer.from("AR+LCAAAAAAAAApjZGFgYGBkZGBgYGKAABCbkZ2BgQGEeaAYLCpyweXGhy+37BOeXlC6/fOW/ayZILDTPhQMrtozdosyMPz5////BXaoUb+hZuowQgV8mSFGvWCGCAAAxrWp738AAAA=", "base64");
    expect(isPacked(motion) && isPacked(boxes)).toBe(true);
    expect(unpackFrames(motion, boxes)).toStrictEqual(STORED);
    // Another format is not read as this one.
    expect(isPacked(Buffer.from([motion[0]! + 1, ...motion.subarray(1)]))).toBe(false);
    expect(isPacked(null)).toBe(false);
  });
});

const STORED: TrackingFrame[] = [
  { t: 600, cam: null, dets: [{ track_id: 7, box: [0.4212, 0.5515, 0.0251, 0.0845] }] },
  { t: 600.067, cam: [1.000123456, -0.000012, 0.0031, 0.000001, 0.99987, -0.002, 1e-9, -2.5e-8], dets: [{ track_id: 7, box: [0.4215, 0.5511, 0.0251, 0.0846], interp: true }, { track_id: 12, box: [0.1, 0.2, 0.03, 0.1] }] },
  { t: 600.133, dets: [] },
  { t: 600.2, cam: [1, 0, 1 / 3, 0, 1, 0, 0, 0], dets: [{ track_id: 12, box: [1 / 3, 0.2, 0.03, 0.1] }] },
];
