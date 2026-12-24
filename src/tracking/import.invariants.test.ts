import { readFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { prepareRun, readChunk, type TrackingSource } from "./import";

// Invariants of an imported run (docs/invariants.md). Everything downstream reads a run's frames chunk by chunk
// in index order and takes them to be in time order: `noteEnds` ("frames arrive in time order"), the binary
// searches over frames, `carryAnchors` ("frames must be in time order"), the speed steps in `field-metrics.ts`.

// Header and first chunk of the worker's run on the RX 7800 XT (shared with the tracker's tests).
const DIR = new URL("../../tracker/tests/fixtures/schema/real-run/", import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the fixture is edited freely
type Json = any;
const realHeader = (): Json => JSON.parse(readFileSync(new URL("header.json", DIR), "utf8"));
const realChunk = (): Json => JSON.parse(gunzipSync(readFileSync(new URL("0000.json.gz", DIR))).toString("utf8"));

/** The real run cut to two chunks: the fixture's 10 s of frames moved to start at `a`, then again at `b`. */
function twoChunks(a: number, b: number): TrackingSource {
  const header = realHeader();
  const moved = (index: number, by: number) => {
    const chunk = realChunk();
    chunk.index = index;
    chunk.start_t = by;
    chunk.end_t = by + 10;
    for (const f of chunk.frames) {
      f.t = Math.round((f.t + by) * 1000) / 1000;
      f.i += Math.round(by * 15);
    }
    return chunk;
  };
  const chunks = [moved(0, a), moved(1, b)];
  header.chunks.items = chunks.map((c) => ({ index: c.index, start_t: c.start_t, end_t: c.end_t, frames: c.frames.length, dets: 0 }));
  header.scene_cuts = [];
  return { header: async () => header, chunk: async (index) => gzipSync(JSON.stringify(chunks[index])) };
}

describe("prepareRun", () => {
  /** Every pair of starts on a 2.5 s grid: chunks in order, touching, overlapping, the same, and backwards. */
  const STARTS = [0, 2.5, 5, 10, 15];

  it("accepts chunks that follow one another, frames in time order and each track's ends right", async () => {
    for (const a of STARTS)
      for (const b of STARTS) {
        if (b < a + 10) continue;
        const run = await prepareRun(twoChunks(a, b));
        const frames = run.chunks.flatMap((c) => readChunk(c.data));
        for (let k = 1; k < frames.length; k++) expect(frames[k]!.t).toBeGreaterThan(frames[k - 1]!.t);
        const seen = new Map<number, { firstT: number; lastT: number; firstBox: number[]; lastBox: number[] }>();
        for (const f of frames)
          for (const d of f.dets) {
            const s = seen.get(d.track_id) ?? { firstT: f.t, firstBox: d.box, lastT: f.t, lastBox: d.box };
            seen.set(d.track_id, { ...s, lastT: f.t, lastBox: d.box });
          }
        expect(seen.size).toBeGreaterThan(0);
        expect(new Map(run.tracks.map(({ trackId, firstT, lastT, firstBox, lastBox }) => [trackId, { firstT, lastT, firstBox, lastBox }]))).toEqual(seen);
      }
  });

  // The header check once did not ask chunk windows to follow one another. Windows [0, 10) and [0, 10), each holding
  // the same 10 s of frames, were imported, and read back in index order the frames went from 9.943 s back to 0 s.
  // A hand-made or damaged upload is all it takes; what reads the run then misplaces anchors, counts a jump at
  // every repeated moment and loses the start of each track.
  it("never imports a run whose frames go back in time", async () => {
    const wrong: string[] = [];
    for (const a of STARTS)
      for (const b of STARTS) {
        let run;
        try {
          run = await prepareRun(twoChunks(a, b));
        } catch {
          continue;
        }
        const frames = run.chunks.flatMap((c) => readChunk(c.data));
        const back = frames.findIndex((f, k) => k > 0 && f.t <= frames[k - 1]!.t);
        if (back > 0) wrong.push(`[${a}, ${a + 10}) then [${b}, ${b + 10}): ${frames[back - 1]!.t} s then ${frames[back]!.t} s`);
        const first = new Map<number, number>();
        for (const f of frames) for (const d of f.dets) first.set(d.track_id, Math.min(first.get(d.track_id) ?? Infinity, f.t));
        const late = run.tracks.find((t) => t.firstT !== first.get(t.trackId));
        if (late) wrong.push(`[${a}, ${a + 10}) then [${b}, ${b + 10}): track ${late.trackId} starts at ${late.firstT} s, seen at ${first.get(late.trackId)} s`);
      }
    expect(wrong).toEqual([]);
  });
});
