import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { apply, blendMappings, carryAnchors, FIELDS, invert, mul, scaleTo1, solveHomography, type FieldAnchor, type FrameMapping, type Mat3, type Vec2 } from "./field";
import type { TrackingFrame } from "./schema";

// Invariants of carrying anchors through a shot (docs/invariants.md). Statements that must hold for any frames,
// cuts and anchors the importer and the anchor route can produce, checked on generated ones.

/** A plausible oblique drone view: normalized frame -> field metres. */
const IMAGE_TO_FIELD = invert([0.006, 0.004, 0.2, -0.0005, 0.012, 0.25, 0.0004, 0.006, 1])!;
const STILL: NonNullable<TrackingFrame["cam"]> = [1, 0, 0, 0, 1, 0, 0, 0];

const anchorAt = (id: string, t: number): FieldAnchor => ({ id, t, field: "wfdf", points: [], homography: IMAGE_TO_FIELD });

const shotOf = (cuts: readonly number[], t: number) => cuts.filter((c) => c <= t).length;

/**
 * Frames in strictly increasing time (gaps of 1 ms to 3 s, as a run tracked without motion stores only frames
 * with boxes), each with the drone still or its motion unknown, cuts on frame times and between them, and anchors
 * at frame times, on cuts and anywhere near.
 */
const film = fc
  .record({
    gapsMs: fc.array(fc.oneof(fc.integer({ min: 1, max: 200 }), fc.integer({ min: 200, max: 3000 })), { minLength: 1, maxLength: 40 }),
    unknown: fc.array(fc.boolean(), { minLength: 40, maxLength: 40 }),
    cutPicks: fc.array(fc.oneof(fc.nat(), fc.double({ min: 0, max: 1, noNaN: true })), { maxLength: 4 }),
    anchorPicks: fc.array(fc.oneof(fc.nat(), fc.double({ min: -0.2, max: 1.2, noNaN: true })), { minLength: 1, maxLength: 3 }),
    assumeStill: fc.boolean(),
  })
  .map(({ gapsMs, unknown, cutPicks, anchorPicks, assumeStill }) => {
    let ms = 0;
    const frames: TrackingFrame[] = gapsMs.map((g, k) => {
      ms += g;
      return { i: k, t: ms / 1000, dets: [], cam: k === 0 || unknown[k] ? null : STILL };
    });
    const span = frames.at(-1)!.t;
    const at = (pick: number) => (Number.isInteger(pick) ? frames[pick % frames.length]!.t : pick * span);
    const sceneCuts = [...new Set(cutPicks.map(at))].sort((a, b) => a - b);
    const anchors = anchorPicks.map((p, k) => {
      // An anchor on a cut: the coach clicked the first frame of a drone flight.
      const t = Number.isInteger(p) && sceneCuts.length ? sceneCuts[p % sceneCuts.length]! : at(p);
      return anchorAt(`a${k}`, t);
    });
    return { frames, sceneCuts, anchors, assumeStill };
  });

describe("carryAnchors", () => {
  // COUNTEREXAMPLE. An anchor clicked on the first frame of a drone flight also maps the flight before it:
  // a stretch takes every anchor within `slack` (at least 0.2 s, the mean frame interval when larger) of its
  // ends, wherever the cut is. Minimal: frames at 0.1 s and 0.2 s, a cut at 0.2 s, the anchor at 0.2 s; the
  // frame at 0.1 s (the shot before) is mapped with it. On real film the whole previous flight, up to 90 s,
  // gets the next flight's picture-to-field mapping when it has no anchor of its own (or a blend with it
  // when it does), so every position, distance, speed and in-play call there is computed on the wrong field.
  it.fails("never carries an anchor across a scene cut", () => {
    const minimal = {
      frames: [
        { i: 0, t: 0.1, dets: [], cam: null },
        { i: 1, t: 0.2, dets: [], cam: STILL },
      ] as TrackingFrame[],
      sceneCuts: [0.2],
      anchors: [anchorAt("a0", 0.2)],
      assumeStill: false,
    };
    fc.assert(
      fc.property(film, ({ frames, sceneCuts, anchors, assumeStill }) => {
        const maps = carryAnchors(frames, anchors, { sceneCuts, assumeStill });
        const byId = new Map(anchors.map((a) => [a.id, a]));
        maps.forEach((m, k) => {
          if (!m) return;
          expect(shotOf(sceneCuts, byId.get(m.anchorId)!.t)).toBe(shotOf(sceneCuts, frames[k]!.t));
        });
      }),
      { examples: [[minimal]], numRuns: 300 },
    );
  });

  it("gives one mapping per frame, never carried further than the carry limit", () => {
    fc.assert(
      fc.property(film, fc.integer({ min: 1, max: 90 }), ({ frames, sceneCuts, anchors, assumeStill }, maxCarrySec) => {
        const maps = carryAnchors(frames, anchors, { sceneCuts, assumeStill, maxCarrySec });
        expect(maps).toHaveLength(frames.length);
        for (const m of maps) if (m) expect(m.carrySec).toBeLessThanOrEqual(maxCarrySec);
      }),
      { numRuns: 300 },
    );
  });

  it("maps every frame of a still shot with its one anchor exactly", () => {
    fc.assert(
      fc.property(film, ({ frames, anchors }) => {
        // One shot, drone still throughout, one anchor inside it: every frame is the anchor's picture.
        const still = frames.map((f, k) => ({ ...f, cam: k === 0 ? null : STILL }));
        const a = { ...anchors[0]!, t: still[Math.floor(still.length / 2)]!.t };
        const maps = carryAnchors(still, [a], { sceneCuts: [] });
        for (const [k, m] of maps.entries()) {
          if (Math.abs(still[k]!.t - a.t) > 90) continue;
          for (const p of [[0.2, 0.3], [0.8, 0.9]] as Vec2[]) {
            const want = apply(IMAGE_TO_FIELD, p)!;
            const got = apply(m!.homography, p)!;
            expect(Math.hypot(got[0] - want[0], got[1] - want[1])).toBeLessThan(1e-9);
          }
        }
      }),
      { numRuns: 200 },
    );
  });
});

describe("blendMappings", () => {
  const field = FIELDS.wfdf;
  const grid: Vec2[] = [0.1, 0.3, 0.5, 0.7, 0.9].flatMap((y) => [0.1, 0.5, 0.9].map((x): Vec2 => [x, y]));

  it("of a mapping with itself is that mapping", () => {
    fc.assert(
      fc.property(fc.double({ min: 0.01, max: 90, noNaN: true }), fc.double({ min: 0.01, max: 90, noNaN: true }), (e, l) => {
        const early: FrameMapping = { homography: IMAGE_TO_FIELD, anchorId: "a", carrySec: e };
        const late: FrameMapping = { homography: IMAGE_TO_FIELD, anchorId: "b", carrySec: l };
        const H = blendMappings(early, late, field);
        expect(H).not.toBeNull();
        for (const p of grid) {
          const want = apply(IMAGE_TO_FIELD, p)!;
          const got = apply(H as Mat3, p)!;
          expect(Math.hypot(got[0] - want[0], got[1] - want[1])).toBeLessThan(1e-6);
        }
      }),
      { numRuns: 200 },
    );
  });

  it("lands between the two mappings at every ground point, nearer the nearer anchor", () => {
    // Two anchors a few metres apart (well under MAX_BLEND_GAP_M): the blend at a point is on the segment
    // between the two mappings' answers, at the share the carry times give.
    fc.assert(
      fc.property(
        fc.double({ min: -3, max: 3, noNaN: true }),
        fc.double({ min: -3, max: 3, noNaN: true }),
        fc.double({ min: 0.1, max: 60, noNaN: true }),
        fc.double({ min: 0.1, max: 60, noNaN: true }),
        (dx, dy, e, l) => {
          const shifted: Mat3 = [...IMAGE_TO_FIELD];
          // Moving the whole field by (dx, dy) metres: add the shift times the projective row.
          for (let j = 0; j < 3; j++) {
            shifted[j] = IMAGE_TO_FIELD[j]! + dx * IMAGE_TO_FIELD[6 + j]!;
            shifted[3 + j] = IMAGE_TO_FIELD[3 + j]! + dy * IMAGE_TO_FIELD[6 + j]!;
          }
          const H = blendMappings(
            { homography: IMAGE_TO_FIELD, anchorId: "a", carrySec: e },
            { homography: shifted, anchorId: "b", carrySec: l },
            field,
          );
          expect(H).not.toBeNull();
          const w = e / (e + l);
          for (const p of grid) {
            const a = apply(IMAGE_TO_FIELD, p)!;
            const got = apply(H!, p)!;
            expect(Math.abs(got[0] - (a[0] + dx * w))).toBeLessThan(1e-6);
            expect(Math.abs(got[1] - (a[1] + dy * w))).toBeLessThan(1e-6);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("apply, invert and solveHomography", () => {
  /**
   * Picture-to-field mappings a drone gives: turned any way, 20 to 200 m across the frame, the field anywhere
   * near it, and tilted so the far side of the picture covers many times the ground of the near side, the
   * whole frame in front of the camera (w at least 0.2 over the frame).
   */
  const mapping = fc
    .record({
      turn: fc.double({ min: -Math.PI, max: Math.PI, noNaN: true }),
      scale: fc.double({ min: 20, max: 200, noNaN: true }),
      stretch: fc.double({ min: 0.5, max: 2, noNaN: true }),
      shift: fc.tuple(fc.double({ min: -100, max: 200, noNaN: true }), fc.double({ min: -100, max: 100, noNaN: true })),
      tilt: fc.tuple(fc.double({ min: -0.4, max: 0.4, noNaN: true }), fc.double({ min: -0.4, max: 0.8, noNaN: true })),
    })
    .map(({ turn, scale, stretch, shift: [tx, ty], tilt: [px, py] }): Mat3 => {
      const [c, s] = [Math.cos(turn) * scale, Math.sin(turn) * scale];
      const similar: Mat3 = [c, -s * stretch, tx, s, c * stretch, ty, 0, 0, 1];
      return mul(similar, [1, 0, 0, 0, 1, 0, px, py, 1]);
    });
  const inFrame = fc.tuple(fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true })) as fc.Arbitrary<Vec2>;

  it("take a point of the frame to the field and back where it was", () => {
    fc.assert(
      fc.property(mapping, fc.array(inFrame, { minLength: 1, maxLength: 8 }), (H, points) => {
        const back = invert(H);
        expect(back).not.toBeNull();
        for (const p of points) {
          const q = apply(back!, apply(H, p)!)!;
          expect(Math.hypot(q[0] - p[0], q[1] - p[1])).toBeLessThan(1e-9);
        }
      }),
      { numRuns: 500 },
    );
  });

  it("invert twice to the same mapping", () => {
    fc.assert(
      fc.property(mapping, (H) => {
        const twice = scaleTo1(invert(invert(H)!)!);
        const once = scaleTo1(H);
        for (let k = 0; k < 9; k++) expect(Math.abs(twice[k]! - once[k]!)).toBeLessThanOrEqual(1e-9 * Math.max(1, Math.abs(once[k]!)));
      }),
      { numRuns: 500 },
    );
  });

  it("find the mapping again from the frame's corners and where they land", () => {
    const corners: Vec2[] = [[0, 0], [1, 0], [1, 1], [0, 1]];
    fc.assert(
      fc.property(mapping, fc.array(inFrame, { minLength: 1, maxLength: 8 }), (H, points) => {
        const found = solveHomography(corners, corners.map((p) => apply(H, p)!));
        expect(found).not.toBeNull();
        for (const p of points) {
          const want = apply(H, p)!;
          const got = apply(found!, p)!;
          expect(Math.hypot(got[0] - want[0], got[1] - want[1])).toBeLessThan(1e-6);
        }
      }),
      { numRuns: 500 },
    );
  });
});
