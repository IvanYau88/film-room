import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Suggestion, TrackEnds, TrackLabel } from "./labels";
import { boxesAt, buildOverlayFrames, packOverlayFrames, unpackOverlayFrames } from "./overlay";
import type { TrackingFrame } from "./schema";

// Invariants of the overlay sent to the page (docs/invariants.md): built from the frames, the names and the
// marks, packed for the wire and unpacked, a box comes back as it was, and the boxes drawn between two frames
// stay between them.

const TRACKS = [1, 2, 3, 4, 5, 6];
const unit = fc.integer({ min: 0, max: 10_000 }).map((v) => v / 10_000);
const scene = fc
  .record({
    times: fc.uniqueArray(fc.integer({ min: 0, max: 600 }), { maxLength: 25 }),
    present: fc.array(fc.subarray(TRACKS), { minLength: 25, maxLength: 25 }),
    boxes: fc.array(fc.tuple(unit, unit, unit, unit, fc.boolean(), fc.option(fc.constantFrom("AAEC", "BQkJ"), { nil: undefined })), { minLength: 150, maxLength: 150 }),
    labels: fc.array(fc.record({ trackId: fc.constantFrom(...TRACKS), playerId: fc.constantFrom("p1", "p2"), a: fc.integer({ min: 0, max: 600 }), b: fc.integer({ min: 0, max: 600 }) }), { maxLength: 5 }),
    suggested: fc.subarray(TRACKS),
    hidden: fc.subarray(TRACKS),
    opponents: fc.subarray(TRACKS),
    inPlay: fc.array(fc.option(fc.subarray(TRACKS)), { minLength: 25, maxLength: 25 }),
    team: fc.array(fc.constantFrom<TrackEnds["team"]>("A", "B", "unknown", null), { minLength: 6, maxLength: 6 }),
    offset: fc.integer({ min: -5000, max: 5000 }).map((v) => v / 1000),
  })
  .map((s) => {
    const sorted = [...s.times].sort((a, b) => a - b);
    const frames: TrackingFrame[] = sorted.map((v, k) => ({
      i: k,
      t: v / 15,
      dets: s.present[k]!.map((trackId) => {
        const [x, y, w, h, interp, outline] = s.boxes[(k * 6 + trackId) % 150]!;
        return { track_id: trackId, box: [x, y, w, h] as [number, number, number, number], conf: interp ? null : 0.9, ...(interp ? { interp: true as const } : {}), ...(outline ? { outline } : {}) };
      }),
    }));
    const labels: TrackLabel[] = s.labels.map((l, k) => ({ id: `l${k}`, trackId: l.trackId, playerId: l.playerId, startT: Math.min(l.a, l.b) / 15, endT: Math.max(l.a, l.b) / 15 }));
    const suggestions = new Map<number, Suggestion>(s.suggested.map((id) => [id, { playerId: "p3", fromTrackId: 0, confidence: 0.95 }]));
    const tracks = TRACKS.map((id, k): TrackEnds => ({ trackId: id, firstT: 0, lastT: 40, firstBox: [0, 0, 0.1, 0.1], lastBox: [0, 0, 0.1, 0.1], team: s.team[k]! }));
    const inPlay = new Map(frames.flatMap((f, k) => (s.inPlay[k] ? [[f.t, new Set(s.inPlay[k])] as const] : [])));
    return { frames, labels, suggestions, tracks, hidden: s.hidden, opponents: s.opponents, inPlay, offset: s.offset };
  });

describe("overlay frames", () => {
  it("never show a hidden track, nor a suggestion on a named box or an opponent", () => {
    fc.assert(
      fc.property(scene, (s) => {
        const out = buildOverlayFrames(s.frames, s.offset, s.labels, s.suggestions, s.tracks, s.hidden, s.opponents, s.inPlay);
        expect(out).toHaveLength(s.frames.length);
        out.forEach((f, k) => {
          expect(f.t).toBe(s.frames[k]!.t + s.offset);
          for (const b of f.boxes) {
            expect(s.hidden).not.toContain(b.trackId);
            if (b.playerId || b.opponent) expect(b.suggestion).toBeNull();
            const playing = s.inPlay.get(s.frames[k]!.t);
            expect(b.offField === true).toBe(playing !== undefined && !playing.has(b.trackId));
          }
        });
      }),
      { numRuns: 300 },
    );
  });

  it("come back from the wire as they were, boxes to a fifth of a pixel and outlines only when asked", () => {
    fc.assert(
      fc.property(scene, fc.boolean(), (s, outlines) => {
        const built = buildOverlayFrames(s.frames, s.offset, s.labels, s.suggestions, s.tracks, s.hidden, s.opponents, s.inPlay);
        const back = unpackOverlayFrames(JSON.parse(JSON.stringify(packOverlayFrames(built, outlines))));
        expect(back).toHaveLength(built.length);
        back.forEach((f, k) => {
          const o = built[k]!;
          expect(f.t).toBe(o.t);
          expect(f.boxes).toHaveLength(o.boxes.length);
          f.boxes.forEach((b, j) => {
            const a = o.boxes[j]!;
            b.box.forEach((v, i) => expect(Math.abs(v - a.box[i]!)).toBeLessThanOrEqual(0.00005 + 1e-12));
            expect({ ...b, box: a.box, outline: undefined }).toEqual({ ...a, outline: undefined });
            expect(b.outline).toBe(outlines ? a.outline : undefined);
          });
        });
      }),
      { numRuns: 300 },
    );
  });

  it("drawn between two frames stay between the two boxes, and on a frame are that frame's", () => {
    fc.assert(
      fc.property(scene, fc.double({ min: 0, max: 1, noNaN: true }), fc.nat(), (s, along, pick) => {
        const built = buildOverlayFrames(s.frames, 0, s.labels, s.suggestions, s.tracks);
        fc.pre(built.length >= 2);
        const k = pick % (built.length - 1);
        const [a, b] = [built[k]!, built[k + 1]!];
        const gap = b.t - a.t;
        expect(boxesAt(built, a.t, gap)!.boxes.map((x) => x.box)).toEqual(a.boxes.map((x) => x.box));
        const t = a.t + along * gap;
        const drawn = boxesAt(built, t, gap)!;
        for (const d of drawn.boxes) {
          const from = a.boxes.find((x) => x.trackId === d.trackId);
          const to = b.boxes.find((x) => x.trackId === d.trackId);
          if (!from || !to) continue;
          d.box.forEach((v, i) => {
            expect(v).toBeGreaterThanOrEqual(Math.min(from.box[i]!, to.box[i]!) - 1e-12);
            expect(v).toBeLessThanOrEqual(Math.max(from.box[i]!, to.box[i]!) + 1e-12);
          });
        }
      }),
      { numRuns: 300 },
    );
  });
});
