import { describe, expect, it } from "vitest";
import {
  apply,
  carryAnchors,
  checkAnchor,
  DEFAULT_PITCH,
  fieldLines,
  FIELDS,
  fieldSpec,
  hasLandmark,
  landmarks,
  measurePitch,
  projectFieldLines,
  invert,
  landmarkAt,
  mul,
  solveHomography,
  type AnchorPoint,
  type FieldAnchor,
  type LandmarkId,
  type Mat3,
  type Vec2,
} from "./field";
import type { TrackingFrame } from "./schema";

const field = FIELDS.wfdf;

/** A plausible oblique drone view: field metres -> normalized frame coordinates. */
const FIELD_TO_IMAGE: Mat3 = [0.006, 0.004, 0.2, -0.0005, 0.012, 0.25, 0.0004, 0.006, 1];
const IMAGE_TO_FIELD = invert(FIELD_TO_IMAGE)!;

const seen = (H: Mat3, at: Vec2): Vec2 => apply(H, at)!;

const click = (ids: LandmarkId[], fieldToImage: Mat3 = FIELD_TO_IMAGE): AnchorPoint[] =>
  ids.map((landmark) => ({ landmark, image: seen(fieldToImage, landmarkAt(field, landmark)) }));

const CORNERS: LandmarkId[] = ["A-goal-1", "A-goal-2", "B-goal-1", "B-goal-2"];

function close(a: Vec2 | null, b: Vec2, tol = 1e-3) {
  expect(a).not.toBeNull();
  expect(a![0]).toBeCloseTo(b[0], -Math.log10(tol));
  expect(a![1]).toBeCloseTo(b[1], -Math.log10(tol));
}

describe("solveHomography", () => {
  it("recovers a perspective mapping from four points", () => {
    const pts: Vec2[] = [
      [18, 0],
      [18, 37],
      [82, 0],
      [82, 37],
    ];
    const H = solveHomography(
      pts.map((p) => seen(FIELD_TO_IMAGE, p)),
      pts,
    )!;
    close(apply(H, seen(FIELD_TO_IMAGE, [50, 20])), [50, 20]);
    close(apply(H, seen(FIELD_TO_IMAGE, [3, 33])), [3, 33]);
  });

  it("refuses degenerate points", () => {
    const line: Vec2[] = [
      [0, 0],
      [1, 1],
      [2, 2],
      [3, 3],
    ];
    expect(solveHomography(line, line)).toBeNull();
  });
});

describe("checkAnchor", () => {
  it("accepts four goal-line cones and five or more marks that agree", () => {
    expect(checkAnchor(field, click(CORNERS)).problem).toBeNull();
    const five = checkAnchor(field, click([...CORNERS, "A-brick"]));
    expect(five.problem).toBeNull();
    expect(five.maxErrorM!).toBeLessThan(0.01);
  });

  it("takes the centre mark, where a field has one", () => {
    const half = checkAnchor(field, click(["A-goal-1", "A-goal-2", "A-brick", "mid-centre"]));
    expect(half.problem).toBeNull();
    expect(half.maxErrorM!).toBeLessThan(0.01);
    // A mapping from one half of the field still places the far goal line.
    close(apply(half.homography!, seen(FIELD_TO_IMAGE, [82, 10])), [82, 10], 1e-2);
    expect(landmarkAt(field, "mid-centre")).toEqual([50, 18.5]);
    expect(hasLandmark(FIELDS.soccer, "mid-centre")).toBe(false);
  });

  it("explains what is wrong with unusable clicks", () => {
    expect(checkAnchor(field, click(CORNERS.slice(0, 3))).problem).toMatch(/at least 4/);
    expect(checkAnchor(field, click(["A-back-1", "A-goal-1", "B-goal-1", "B-back-1"])).problem).toMatch(/one line/);
    const twice = click(CORNERS);
    twice[3] = { ...twice[3]!, landmark: "A-goal-1" };
    expect(checkAnchor(field, twice).problem).toMatch(/only once/);
  });

  it("catches a mislabelled mark when there are spare points", () => {
    const pts = click([...CORNERS, "A-brick", "B-brick"]);
    [pts[4], pts[5]] = [{ ...pts[4]!, landmark: "B-brick" }, { ...pts[5]!, landmark: "A-brick" }];
    const c = checkAnchor(field, pts);
    expect(c.homography).toBeNull();
    expect(c.problem).toMatch(/disagree/);
  });

  it("catches swapped corners that fold the field, and lets a whole-field relabel through", () => {
    const folded = click(CORNERS);
    [folded[0], folded[2]] = [{ ...folded[0]!, landmark: "B-goal-1" }, { ...folded[2]!, landmark: "A-goal-1" }];
    expect(checkAnchor(field, folded).problem).toMatch(/folded/);
    // Calling end B "A" (a half turn of the field) is a consistent choice, not a mistake.
    const turned = click(CORNERS).map((p, k) => ({ ...p, landmark: (["B-goal-2", "B-goal-1", "A-goal-2", "A-goal-1"] as const)[k]! }));
    expect(checkAnchor(field, turned).problem).toBeNull();
  });
});

/** A drone drifting: each processed frame the picture shifts, turns and tilts a little. */
function movingShot(n: number, fps: number, t0 = 0): { frames: TrackingFrame[]; fieldToImage: Mat3[] } {
  const frames: TrackingFrame[] = [];
  const views: Mat3[] = [];
  let view = FIELD_TO_IMAGE;
  for (let k = 0; k < n; k++) {
    const a = 0.002;
    const step: Mat3 = [Math.cos(a), -Math.sin(a), 0.003, Math.sin(a), Math.cos(a), -0.002, 0.001, -0.0015, 1];
    if (k > 0) view = mul(step, view);
    views.push(view);
    frames.push({
      i: k,
      t: t0 + k / fps,
      dets: [],
      cam: k === 0 ? null : [step[0], step[1], step[2], step[3], step[4], step[5], step[6], step[7]],
    });
  }
  return { frames, fieldToImage: views };
}

const anchor = (t: number, fieldToImage: Mat3, id = "a1"): FieldAnchor => ({ id, t, field: "wfdf", points: click(CORNERS, fieldToImage) });

describe("carryAnchors", () => {
  const { frames, fieldToImage } = movingShot(60, 15);
  const target: Vec2 = [40, 12];

  it("carries an anchor forward and backward through the drone's motion", () => {
    const maps = carryAnchors(frames, [anchor(frames[20]!.t, fieldToImage[20]!)], { sceneCuts: [] });
    for (const k of [0, 10, 20, 35, 59]) {
      const m = maps[k]!;
      expect(m.anchorId).toBe("a1");
      close(apply(m.homography, seen(fieldToImage[k]!, target)), target, 1e-2);
    }
    expect(maps[59]!.carrySec).toBeCloseTo(39 / 15);
  });

  it("uses the nearest anchor when there are several", () => {
    const maps = carryAnchors(frames, [anchor(frames[5]!.t, fieldToImage[5]!, "early"), anchor(frames[50]!.t, fieldToImage[50]!, "late")], {
      sceneCuts: [],
    });
    expect(maps[10]!.anchorId).toBe("early");
    expect(maps[40]!.anchorId).toBe("late");
  });

  it("stops at a scene cut, a frame whose motion is unknown, and the carry limit", () => {
    const cut = carryAnchors(frames, [anchor(0, fieldToImage[0]!)], { sceneCuts: [frames[30]!.t] });
    expect(cut[29]).not.toBeNull();
    expect(cut[30]).toBeNull();

    const broken = frames.map((f, k) => (k === 25 ? { ...f, cam: null } : f));
    const gap = carryAnchors(broken, [anchor(0, fieldToImage[0]!)], { sceneCuts: [] });
    expect(gap[24]).not.toBeNull();
    expect(gap[25]).toBeNull();

    const short = carryAnchors(frames, [anchor(0, fieldToImage[0]!)], { sceneCuts: [], maxCarrySec: 1 });
    expect(short[15]).not.toBeNull();
    expect(short[16]).toBeNull();
  });

  it("treats frames without motion as still when asked (a hovering drone)", () => {
    const still: TrackingFrame[] = Array.from({ length: 10 }, (_, k) => ({ i: k, t: k, dets: [] }));
    expect(carryAnchors(still, [anchor(3, FIELD_TO_IMAGE)], { sceneCuts: [] }).filter(Boolean)).toHaveLength(1);
    const maps = carryAnchors(still, [anchor(3, FIELD_TO_IMAGE)], { sceneCuts: [], assumeStill: true });
    close(apply(maps[9]!.homography, seen(FIELD_TO_IMAGE, target)), target);
  });

  it("ignores anchors whose clicks are unusable", () => {
    const bad = { ...anchor(0, fieldToImage[0]!), points: click(CORNERS.slice(0, 3)) };
    expect(carryAnchors(frames, [bad], { sceneCuts: [] }).every((m) => m === null)).toBe(true);
  });

  it("matches the true field position from the image the anchor was clicked on", () => {
    const maps = carryAnchors(frames, [anchor(0, fieldToImage[0]!)], { sceneCuts: [] });
    close(apply(maps[0]!.homography, seen(FIELD_TO_IMAGE, [70, 30])), apply(IMAGE_TO_FIELD, seen(FIELD_TO_IMAGE, [70, 30]))!);
  });
});

describe("soccer pitch paint", () => {
  const TRUE_SIZE = { length: 100, width: 64 };
  const pitch = fieldSpec("soccer", TRUE_SIZE);
  /** An oblique drone view over a 100 x 64 m pitch. */
  const VIEW: Mat3 = [0.0055, 0.0035, 0.12, -0.0004, 0.0105, 0.2, 0.0003, 0.005, 1];
  // Small, fixed click errors (about a pixel or two on a 1080p frame).
  const JITTER: Vec2[] = [
    [0.0008, -0.0005],
    [-0.0006, 0.0007],
    [0.0004, 0.0009],
    [-0.0009, -0.0003],
    [0.0007, 0.0002],
    [-0.0002, -0.0008],
    [0.0005, -0.0006],
    [-0.0007, 0.0004],
  ];
  const clickPitch = (ids: LandmarkId[], noisy = false): AnchorPoint[] =>
    ids.map((landmark, k) => {
      const [x, y] = seen(VIEW, landmarkAt(pitch, landmark));
      const [dx, dy] = noisy ? JITTER[k % JITTER.length]! : [0, 0];
      return { landmark, image: [x + dx, y + dy] };
    });

  it("lists the paint's marks and lines at the pitch size", () => {
    expect(landmarkAt(pitch, "S-centre")).toEqual([50, 32]);
    expect(landmarkAt(pitch, "S-B-spot")).toEqual([89, 32]);
    expect(landmarkAt(pitch, "S-A-box-1")[1]).toBeCloseTo(32 - 20.16);
    expect(landmarks(pitch).every((l) => hasLandmark(pitch, l.id))).toBe(true);
    // The centre circle is drawn as chords that stay on its radius.
    const lines = fieldLines(pitch);
    expect(lines.length).toBeGreaterThan(40);
    for (const [a] of lines.filter(([a, b]) => Math.abs(a[0] - 50) < 9.2 && Math.abs(b[0] - 50) < 9.2 && a[1] > 5 && a[1] < 59)) {
      if (a[0] !== 50) expect(Math.hypot(a[0] - 50, a[1] - 32)).toBeCloseTo(9.15, 6);
    }
  });

  it("refuses ultimate marks on a soccer pitch and soccer marks on an ultimate field", () => {
    expect(checkAnchor(pitch, click(CORNERS)).problem).toMatch(/not on/);
    const soccerOnUltimate = clickPitch(["S-A-box-1", "S-A-box-2", "S-circle-1", "S-circle-2"]);
    expect(checkAnchor(FIELDS.wfdf, soccerOnUltimate).problem).toMatch(/not on/);
  });

  it("measures both sides from a box, the circle and a corner", () => {
    const ids: LandmarkId[] = ["S-A-corner-1", "S-A-box-1", "S-A-box-2", "S-A-spot", "S-circle-1", "S-centre", "S-circle-2", "S-half-2"];
    const fit = measurePitch(clickPitch(ids, true));
    expect(fit.measured).toEqual({ length: "measured", width: "measured" });
    expect(Math.abs(fit.size.length - 100)).toBeLessThan(1.5);
    expect(Math.abs(fit.size.width - 64)).toBeLessThan(1.5);
    expect(fit.plusMinusM.length).toBeGreaterThan(0);
    expect(fit.plusMinusM.length).toBeLessThanOrEqual(3);
    const check = checkAnchor(fieldSpec("soccer", fit.size), clickPitch(ids, true));
    expect(check.problem).toBeNull();
    // Mapped back, a player at the far spot lands within a metre or so of it.
    const far = apply(check.homography!, seen(VIEW, [89, 32]))!;
    expect(Math.hypot(far[0] - 89, far[1] - 32)).toBeLessThan(1.5);
  });

  it("keeps the usual size for a side the clicks cannot measure", () => {
    // Only fixed-size markings around one box: the pitch's length and width do not show in them.
    const fit = measurePitch(clickPitch(["S-A-box-goal-1", "S-A-box-1", "S-A-six-1", "S-A-spot", "S-A-arc", "S-A-box-2"]));
    expect(fit.measured.length).toBe("default");
    expect(fit.size.length).toBe(DEFAULT_PITCH.length);
  });

  it("uses a loosely held side rather than the default, which would stretch distances", () => {
    // One half of the pitch, no touchline in view, clicks a few pixels off: the length shows only through
    // the halfway line against the box, so it is held loosely, but still far better than 105 m.
    const ids: LandmarkId[] = ["S-A-box-goal-1", "S-A-box-1", "S-A-box-2", "S-A-spot", "S-A-arc", "S-circle-1", "S-centre", "S-circle-2"];
    const big = (p: AnchorPoint, k: number): AnchorPoint => ({
      ...p,
      image: [p.image[0] + 3 * JITTER[k]![0], p.image[1] + 3 * JITTER[k]![1]],
    });
    const fit = measurePitch(clickPitch(ids).map(big));
    expect(fit.measured.width).toBe("default");
    expect(fit.measured.length).not.toBe("default");
    expect(Math.abs(fit.size.length - 100)).toBeLessThan(Math.abs(DEFAULT_PITCH.length - 100));
  });

  it("measures nothing from four clicks", () => {
    const fit = measurePitch(clickPitch(["S-A-corner-1", "S-A-corner-2", "S-half-1", "S-half-2"]));
    expect(fit).toEqual({ size: DEFAULT_PITCH, measured: { length: "default", width: "default" }, plusMinusM: { length: null, width: null }, rmsM: null });
  });

  it("carries a soccer anchor at its saved size", () => {
    const ids: LandmarkId[] = ["S-A-corner-1", "S-A-box-1", "S-A-box-2", "S-circle-1", "S-circle-2"];
    const anchor: FieldAnchor = { id: "s", t: 1, field: "soccer", points: clickPitch(ids), size: TRUE_SIZE };
    const frames: TrackingFrame[] = [{ i: 0, t: 1, dets: [], cam: [1, 0, 0, 0, 1, 0, 0, 0] }];
    const [m] = carryAnchors(frames, [anchor], { sceneCuts: [] });
    close(apply(m!.homography, seen(VIEW, [70, 10])), [70, 10], 1e-2);
  });
});

describe("blending the anchors before and after a frame", () => {
  // The drone drifts sideways; the motion the tracker recorded is a little off every frame, so a carried
  // mapping wanders away from the paint the longer it is carried.
  const n = 91;
  const frames: TrackingFrame[] = [];
  const views: Mat3[] = [];
  let view = FIELD_TO_IMAGE;
  for (let k = 0; k < n; k++) {
    const step: Mat3 = [1, 0, 0.002, 0, 1, -0.001, 0, 0, 1];
    if (k > 0) view = mul(step, view);
    views.push(view);
    frames.push({ i: k, t: k / 15, dets: [], cam: k === 0 ? null : [1, 0, 0.0024, 0, 1, -0.0008, 0, 0] });
  }
  const target: Vec2 = [50, 18];
  const at = (maps: ReturnType<typeof carryAnchors>, k: number): Vec2 => apply(maps[k]!.homography, seen(views[k]!, target))!;
  const dist = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const start = anchor(frames[0]!.t, views[0]!, "start");
  const end = anchor(frames[n - 1]!.t, views[n - 1]!, "end");
  const fromStart = carryAnchors(frames, [start], { sceneCuts: [] });
  const fromEnd = carryAnchors(frames, [end], { sceneCuts: [] });

  it("slides from one anchor to the other instead of jumping halfway, and shares out the drift", () => {
    const both = carryAnchors(frames, [start, end], { sceneCuts: [] });
    close(at(both, 0), target);
    close(at(both, n - 1), target);
    // Nearest anchor only: the player seems to leap metres where the anchor changes.
    expect(dist(at(fromStart, 45), at(fromEnd, 46))).toBeGreaterThan(2);
    let worstStep = 0;
    let worst = 0;
    let worstNearest = 0;
    for (let k = 0; k < n; k++) {
      if (k > 0) worstStep = Math.max(worstStep, dist(at(both, k), at(both, k - 1)));
      worst = Math.max(worst, dist(at(both, k), target));
      worstNearest = Math.max(worstNearest, dist(at(k <= 45 ? fromStart : fromEnd, k), target));
    }
    expect(worstStep).toBeLessThan(0.3);
    expect(worst).toBeLessThan(worstNearest / 2);
    expect(both[30]!.anchorId).toBe("start");
    expect(both[60]!.anchorId).toBe("end");
    expect(both[60]!.carrySec).toBeCloseTo(30 / 15);
  });

  it("keeps the nearer anchor when the two disagree by metres (one is wrong)", () => {
    const shifted = anchor(frames[n - 1]!.t, mul(views[n - 1]!, [1, 0, 20, 0, 1, 0, 0, 0, 1]), "wrong");
    const both = carryAnchors(frames, [start, shifted], { sceneCuts: [] });
    const fromWrong = carryAnchors(frames, [shifted], { sceneCuts: [] });
    close(at(both, 30), at(fromStart, 30));
    close(at(both, 60), at(fromWrong, 60));
  });

  it("blends nothing across a scene cut", () => {
    const both = carryAnchors(frames, [start, end], { sceneCuts: [frames[40]!.t] });
    close(at(both, 30), at(fromStart, 30));
    expect(both[30]!.anchorId).toBe("start");
  });
});

describe("projectFieldLines", () => {
  it("draws the goal lines where they are in the picture", () => {
    const mapping = { homography: invert(FIELD_TO_IMAGE)!, anchorId: "a", carrySec: 0 };
    const lines = projectFieldLines(mapping, FIELDS.wfdf);
    expect(lines.length).toBeGreaterThan(20);
    const goal = apply(FIELD_TO_IMAGE, [18, 10])!;
    const nearest = Math.min(...lines.flatMap(([a, b]) => [a, b]).map((p) => Math.hypot(p[0] - goal[0], p[1] - goal[1])));
    expect(nearest).toBeLessThan(0.05);
  });
});
