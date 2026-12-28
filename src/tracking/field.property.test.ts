import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { apply, carryAnchors, checkAnchor, FIELDS, invert, landmarkAt, MAX_BLEND_GAP_M, mirrors, mul, onMapPoint, type FieldAnchor, type LandmarkId, type Mat3, type Vec2 } from "./field";
import type { TrackingFrame } from "./schema";

// Property tests for bugs fixed in the field mapping: each states the rule the fix set, for any view or film.

const FIELD = FIELDS.wfdf;

/** A drone's view of the field, picture (0..1) to metres: any scale, slant, place and mild perspective. */
const view = fc
  .tuple(
    fc.double({ min: 40, max: 140, noNaN: true }),
    fc.double({ min: -15, max: 15, noNaN: true }),
    fc.double({ min: -30, max: 30, noNaN: true }),
    fc.double({ min: -15, max: 15, noNaN: true }),
    fc.double({ min: 30, max: 90, noNaN: true }),
    fc.double({ min: -20, max: 20, noNaN: true }),
    fc.double({ min: -0.3, max: 0.3, noNaN: true }),
    fc.double({ min: -0.3, max: 0.3, noNaN: true }),
  )
  .map(([a, b, c, d, e, f, g, h]) => [a, b, c, d, e, f, g, h, 1] as Mat3);

const pictureCoord = fc.double({ min: 0, max: 1, noNaN: true });
const picturePoint = fc.tuple(pictureCoord, pictureCoord) as fc.Arbitrary<Vec2>;

const near = (a: Vec2, b: Vec2, tol: number) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= tol;

describe("the map and which sideline the coach clicked first", () => {
  /** The same view anchored with the sidelines named the other way round: the field turned over across its width. */
  const otherWayRound = (H: Mat3) => mul([1, 0, 0, 0, -1, FIELD.width, 0, 0, 1], H);
  const onMap = (H: Mat3, p: Vec2) => onMapPoint(H, p, FIELD, mirrors(H))!;

  // c2c4db9: which sideline is "sideline 1" depends on how the anchor was clicked, and the map showed players
  // on the wrong side for half of them.
  it("puts every picture point in the same place on the map either way", () => {
    fc.assert(
      fc.property(view, picturePoint, (H, p) => {
        expect(mirrors(H)).not.toBe(mirrors(otherWayRound(H)));
        expect(near(onMap(H, p), onMap(otherWayRound(H), p), 1e-6)).toBe(true);
      }),
    );
  });

  it("never turns the picture over: the camera's left is the map's left", () => {
    const turn = (a: Vec2, b: Vec2, c: Vec2) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    fc.assert(
      fc.property(view, fc.boolean(), picturePoint, picturePoint, picturePoint, (base, flip, a, b, c) => {
        fc.pre(Math.abs(turn(a, b, c)) > 0.02);
        const H = flip ? otherWayRound(base) : base;
        expect(Math.sign(turn(onMap(H, a), onMap(H, b), onMap(H, c)))).toBe(Math.sign(turn(a, b, c)));
      }),
    );
  });
});

describe("an anchor from clicked field marks", () => {
  const CORNERS: LandmarkId[] = ["A-back-1", "A-back-2", "B-back-2", "B-back-1"];
  /** Where each mark shows in the picture of a drone with this view. */
  const clicks = (H: Mat3, marks: LandmarkId[]) => marks.map((landmark) => ({ landmark, image: apply(invert(H)!, landmarkAt(FIELD, landmark))! }));
  /** The four corners with the two on one back line clicked the wrong way round. */
  const swapped = (H: Mat3) => {
    const [a1, a2, b2, b1] = clicks(H, CORNERS);
    return [{ ...a1!, image: a2!.image }, { ...a2!, image: a1!.image }, b2!, b1!];
  };
  /** How far an accepted anchor puts its own clicks from their marks, metres. */
  const worstMiss = (points: ReturnType<typeof clicks>, H: Mat3) =>
    Math.max(...points.map((p) => Math.hypot(apply(H, p.image)![0] - landmarkAt(FIELD, p.landmark)[0], apply(H, p.image)![1] - landmarkAt(FIELD, p.landmark)[1])));

  // f1c54b4: with two corners of one back line swapped the field comes out folded, and is refused rather than
  // used with players mapped through the horizon. Not a fixed bug, but the rule the failing case below breaks:
  // a drone looking across the field, so the corners are not a rectangle in the picture; seen almost straight
  // down is the failing case.
  it("refuses a field folded by two swapped corners", () => {
    const tilt = fc.oneof(fc.double({ min: 0.02, max: 0.3, noNaN: true }), fc.double({ min: -0.3, max: -0.02, noNaN: true }));
    fc.assert(
      fc.property(view, tilt, tilt, (base, g, h) => {
        const H = [...base.slice(0, 6), g, h, 1] as Mat3;
        const folded = checkAnchor(FIELD, swapped(H));
        expect(folded.homography).toBeNull();
        expect(folded.problem).not.toBeNull();
      }),
    );
  });

  // Found by this property, not fixed here: with exactly four marks the fit is taken to be exact and is not
  // checked. Seen straight down, the four corners are a rectangle in the picture give or take a pixel, and two
  // swapped corners can solve to a mapping that misses its own clicks by tens of metres and is accepted.
  // Shrunk counterexample: corners clicked at (100, 700), (100, 100), (1300, 100) and (1300, 700) on a
  // 1920 x 1080 picture, A-back-1 one pixel to the left, A-back-1 and A-back-2 swapped: accepted, 19 m off its
  // own clicks. Flip to `it` once an accepted anchor is checked against its clicks.
  it.fails("never accepts four marks it then maps metres from where they were clicked", () => {
    const nudge = fc.integer({ min: -2, max: 2 });
    const straightDown = fc.record({
      left: fc.integer({ min: 100, max: 600 }),
      right: fc.integer({ min: 1300, max: 1800 }),
      top: fc.integer({ min: 100, max: 400 }),
      bottom: fc.integer({ min: 700, max: 1000 }),
      off: fc.tuple(fc.integer({ min: 0, max: 3 }), nudge, nudge),
    });
    type Clicks = { left: number; right: number; top: number; bottom: number; off: [number, number, number] };
    fc.assert(
      fc.property(straightDown, ({ left, right, top, bottom, off: [which, dx, dy] }: Clicks) => {
        // Whole pixels of a 1920 x 1080 picture, in the order of CORNERS, one corner a pixel or two off.
        const pixels: Vec2[] = [[left, bottom], [left, top], [right, top], [right, bottom]];
        pixels[which] = [pixels[which]![0] + dx, pixels[which]![1] + dy];
        const [a1, a2, b2, b1] = pixels.map((p, k) => ({ landmark: CORNERS[k]!, image: [p[0] / 1920, p[1] / 1080] as Vec2 }));
        const points = [{ ...a1!, image: a2!.image }, { ...a2!, image: a1!.image }, b2!, b1!];
        const got = checkAnchor(FIELD, points);
        if (got.homography) expect(worstMiss(points, got.homography)).toBeLessThan(1);
      }),
      { examples: [[{ left: 100, right: 1300, top: 100, bottom: 700, off: [0, -1, 0] }]] },
    );
  });
});

const anchorAt = (id: string, t: number, homography: Mat3): FieldAnchor => ({ id, t, field: "wfdf", points: [], homography });

describe("a frame between two anchors", () => {
  const stillFrames = (n: number): TrackingFrame[] => Array.from({ length: n + 1 }, (_, i) => ({ i, t: i, dets: [] })) as TrackingFrame[];
  const shift = fc.record({
    metres: fc.oneof(fc.double({ min: 0, max: MAX_BLEND_GAP_M - 0.1, noNaN: true }), fc.double({ min: MAX_BLEND_GAP_M + 0.1, max: 30, noNaN: true })),
    heading: fc.double({ min: 0, max: 2 * Math.PI, noNaN: true }),
  });

  // d5333eb: each frame used its nearest anchor, so players leapt metres halfway between two anchors. Two
  // anchors that agree slide into each other; two that disagree by metres are not mixed (one is wrong).
  it("slides evenly from the earlier anchor to the later one, or keeps the nearer when they disagree", () => {
    fc.assert(
      fc.property(view, shift, fc.integer({ min: 2, max: 30 }), picturePoint, (H, { metres, heading }, n, p) => {
        const d: Vec2 = [Math.cos(heading) * metres, Math.sin(heading) * metres];
        const later = mul([1, 0, d[0], 0, 1, d[1], 0, 0, 1], H);
        const frames = stillFrames(n);
        const maps = carryAnchors(frames, [anchorAt("early", 0, H), anchorAt("late", n, later)], { sceneCuts: [], assumeStill: true });
        const from = apply(H, p)!;
        maps.forEach((m, k) => {
          const share = metres < MAX_BLEND_GAP_M ? k / n : k <= n / 2 ? 0 : 1;
          const want: Vec2 = [from[0] + d[0] * share, from[1] + d[1] * share];
          expect(near(apply(m!.homography, p)!, want, 1e-5)).toBe(true);
        });
      }),
    );
  });
});

describe("carrying an anchor through a shot", () => {
  /** How the picture moved from one processed frame to the next: a small pan, zoom, roll and tilt. */
  const motion = fc
    .tuple(
      fc.double({ min: 0.97, max: 1.03, noNaN: true }),
      fc.double({ min: -0.02, max: 0.02, noNaN: true }),
      fc.double({ min: -0.03, max: 0.03, noNaN: true }),
      fc.double({ min: -0.02, max: 0.02, noNaN: true }),
      fc.double({ min: 0.97, max: 1.03, noNaN: true }),
      fc.double({ min: -0.03, max: 0.03, noNaN: true }),
      fc.double({ min: -0.01, max: 0.01, noNaN: true }),
      fc.double({ min: -0.01, max: 0.01, noNaN: true }),
    )
    .map((m) => [...m]);

  // 7a6dc57: the drone's motion is a homography per frame, chained from the anchor. A spot on the grass keeps
  // its place on the field in every frame of the shot, before the anchor and after it.
  it("keeps a spot on the grass in the same place on the field in every frame", () => {
    fc.assert(
      fc.property(view, fc.array(motion, { minLength: 1, maxLength: 25, size: "max" }), fc.nat(), picturePoint, (H, steps, pick, p) => {
        const frames = [null, ...steps].map((cam, i) => ({ i, t: i / 15, dets: [], cam })) as TrackingFrame[];
        const ak = pick % frames.length;
        const maps = carryAnchors(frames, [anchorAt("a", frames[ak]!.t, H)], { sceneCuts: [] });
        const spot = apply(H, p)!;
        // Where the spot is in each picture: carried frame to frame by the same motions.
        const seen: Vec2[] = [];
        seen[ak] = p;
        for (let k = ak + 1; k < frames.length; k++) seen[k] = apply([...steps[k - 1]!, 1] as Mat3, seen[k - 1]!)!;
        for (let k = ak - 1; k >= 0; k--) seen[k] = apply(invert([...steps[k]!, 1] as Mat3)!, seen[k + 1]!)!;
        maps.forEach((m, k) => expect(near(apply(m!.homography, seen[k]!)!, spot, 1e-5)).toBe(true));
      }),
    );
  });

  const HZ = 15;
  const film = fc.record({
    frames: fc.integer({ min: 2, max: 120 }),
    cuts: fc.uniqueArray(fc.integer({ min: 1, max: 119 }), { maxLength: 5 }),
    anchors: fc.uniqueArray(fc.integer({ min: 0, max: 119 }), { minLength: 1, maxLength: 5 }),
    maxCarrySec: fc.constantFrom(0.5, 2, 90),
  });

  /** Every frame's mapping comes from an anchor in the frame's own shot, no further away than the carry limit. */
  function expectOwnShotOnly({ frames: n, cuts, anchors, maxCarrySec }: { frames: number; cuts: number[]; anchors: number[]; maxCarrySec: number }) {
    const frames = Array.from({ length: n }, (_, i) => ({ i, t: i / HZ, dets: [] })) as TrackingFrame[];
    // A cut is the time of the first frame of the new shot.
    const sceneCuts = cuts.filter((c) => c < n).map((c) => c / HZ);
    const shotOf = (t: number) => sceneCuts.filter((c) => c <= t).length;
    const placed = anchors.filter((k) => k < n).map((k) => anchorAt(`a${k}`, k / HZ, [100, 0, 0, 0, 37, 0, 0, 0, 1]));
    const maps = carryAnchors(frames, placed, { sceneCuts, assumeStill: true, maxCarrySec });
    maps.forEach((m, k) => {
      const t = frames[k]!.t;
      const inReach = placed.filter((a) => shotOf(a.t) === shotOf(t) && Math.abs(a.t - t) <= maxCarrySec);
      if (!m) return expect(inReach).toEqual([]);
      const from = placed.find((a) => a.id === m.anchorId)!;
      expect(shotOf(from.t)).toBe(shotOf(t));
      expect(inReach).toContain(from);
      expect(m.carrySec).toBeCloseTo(Math.abs(from.t - t), 9);
    });
  }

  /** Frames between an anchor and the nearest cut, either side. */
  const clearOfCuts = (anchor: number, cuts: number[]) => Math.min(...cuts.map((c) => (anchor < c ? c - 1 - anchor : anchor - c)), Infinity);

  // f1c54b4: an anchor is carried through its own shot only, and no further than the drone's motion can be trusted.
  it("maps a frame only from an anchor in the same shot, within the carry limit", () => {
    fc.assert(
      fc.property(film, (f) => {
        // Anchors a few frames clear of every cut; the ones right at a cut are the failing case below.
        expectOwnShotOnly({ ...f, anchors: f.anchors.filter((k) => clearOfCuts(k, f.cuts) >= 4) });
      }),
    );
  });

  // Found by this property, not fixed here: an anchor within 0.2 s of a cut (the slack that lets an anchor sit
  // between two processed frames) is also given to the nearest frame of the shot across the cut and carried
  // through it. Shrunk counterexample: 2 frames at 15 Hz, a cut at frame 1, one anchor on frame 0: frame 1, alone
  // in the next shot, is mapped from the anchor before the cut. With the default carry limit an anchor on the
  // last frame before a cut maps the whole next shot, a different view, unless an anchor there is nearer. Flip
  // to `it` once carryAnchors keeps an anchor to its own shot.
  it.fails("maps a frame only from an anchor in the same shot, however close to a cut the anchor is", () => {
    fc.assert(fc.property(film, expectOwnShotOnly), { examples: [[{ frames: 2, cuts: [1], anchors: [0], maxCarrySec: 0.5 }]] });
  });
});
