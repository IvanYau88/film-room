import { describe, expect, it } from "vitest";
import { apply, fieldSpec, FIELDS, invert, landmarkAt, solveHomography, type AnchorPoint, type Mat3, type Vec2 } from "./field";
import { features, fitAnchor, MAX_PITCH_ERROR_M, offFeature, type AnchorTrace, type FeatureId } from "./field-fit";

const pitch = fieldSpec("soccer", { length: 100, width: 64 });
const m = 32;

/**
 * An oblique night-drone view like the 10/26 practice: the box front runs across the bottom of the frame
 * and the centre circle sits far up. Field metres -> normalized frame.
 */
const FIELD_TO_IMAGE: Mat3 = solveHomography(
  [
    [16.5, m - 20.16],
    [16.5, m - 7.31],
    [50 - 9.15, m],
    [50 - 9.15, m - 20.16],
  ],
  // Read off the 10/26 practice at 0:06: the box corner, where the arc meets the box, the near edge of
  // the centre circle, and a point level with it above the box corner.
  [
    [0.375, 0.783],
    [0.914, 0.782],
    [0.89, 0.4],
    [0.47, 0.37],
  ],
)!;
const IMAGE_TO_FIELD = invert(FIELD_TO_IMAGE)!;

const seen = (at: Vec2): Vec2 => apply(FIELD_TO_IMAGE, at)!;
const onScreen = ([u, v]: Vec2) => u > 0.01 && u < 0.99 && v > 0.01 && v < 0.99;

// Fixed, small click errors (about 2 px on a 1080p frame).
const JITTER: Vec2[] = [
  [0.0009, -0.0012],
  [-0.0007, 0.001],
  [0.0011, 0.0006],
  [-0.001, -0.0009],
  [0.0005, 0.0013],
  [-0.0012, 0.0004],
];
let j = 0;
const nudge = ([u, v]: Vec2): Vec2 => {
  const [du, dv] = JITTER[j++ % JITTER.length]!;
  return [u + du, v + dv];
};

/** Clicks along a feature at the given field points, kept where they are in the frame. */
function trace(feature: FeatureId, at: Vec2[]): AnchorTrace {
  const image = at.map(seen).filter(onScreen).map(nudge);
  return { feature, image };
}

const arcPts = (cx: number, from: number, to: number, n: number): Vec2[] =>
  Array.from({ length: n }, (_, k) => {
    const a = from + ((to - from) * k) / (n - 1);
    return [cx + 9.15 * Math.cos(a), m + 9.15 * Math.sin(a)];
  });

function errorAt(H: Mat3, at: Vec2): number {
  const q = apply(H, seen(at))!;
  return Math.hypot(q[0] - at[0], q[1] - at[1]);
}

describe("fitAnchor on soccer paint", () => {
  it("the test view really is oblique and shows the box and the circle", () => {
    expect(onScreen(seen([16.5, m - 20.16]))).toBe(true);
    expect(onScreen(seen([50 - 9.15, m]))).toBe(true);
    expect(IMAGE_TO_FIELD[6] !== 0 || IMAGE_TO_FIELD[7] !== 0).toBe(true);
  });

  /** The 10/26 frame's paint: the box front, its side toward the camera, the first bit of the arc and the near third of the centre circle. */
  function practiceView(): { corner: AnchorPoint; traces: AnchorTrace[] } {
    j = 0;
    return {
      corner: { landmark: "S-A-box-1", image: nudge(seen(landmarkAt(pitch, "S-A-box-1"))) },
      traces: [
        trace("S-A-box-front", [
          [16.5, 13],
          [16.5, 18],
          [16.5, 23],
        ]),
        trace("S-A-box-side-1", [
          [12.5, m - 20.16],
          [15, m - 20.16],
        ]),
        trace("S-A-arc", arcPts(11, -0.92, -0.75, 3)),
        trace("S-centre-circle", arcPts(50, Math.PI * 0.75, Math.PI * 1.35, 6)),
      ],
    };
  }

  it("fits the practice view's paint but says the length is only loosely held", () => {
    const { corner, traces } = practiceView();
    for (const t of traces) expect(t.image.length).toBeGreaterThanOrEqual(2);
    const fit = fitAnchor("soccer", [corner], traces);
    expect(fit.problem).toBeNull();
    expect(fit.maxErrorM).toBeLessThan(0.5);
    // A third of the circle against one box corner: the length is fitted, but only to within many metres.
    expect(fit.pitch!.measured.length).toBe("loose");
    expect(fit.pitch!.plusMinusM.length).toBeGreaterThan(MAX_PITCH_ERROR_M);
    expect(fit.pitch!.measured.width).toBe("default");
  });

  it("with the pitch size given, places players in that view to within a metre or two", () => {
    const { corner, traces } = practiceView();
    const fit = fitAnchor("soccer", [corner], traces, { length: 100, width: 64 });
    expect(fit.problem).toBeNull();
    expect(fit.pitch!.measured).toEqual({ length: "given", width: "given" });
    expect(errorAt(fit.homography!, [20, 15])).toBeLessThan(0.5);
    expect(errorAt(fit.homography!, [30, 25])).toBeLessThan(1);
    expect(errorAt(fit.homography!, [45, 20])).toBeLessThan(2);
  });

  it("holds the length tighter when the halfway line is in view too", () => {
    const { corner, traces } = practiceView();
    const halfway = trace("S-halfway", [
      [50, 6],
      [50, 14],
      [50, 22],
    ]);
    expect(halfway.image.length).toBeGreaterThanOrEqual(2);
    const without = fitAnchor("soccer", [corner], traces);
    const fit = fitAnchor("soccer", [corner], [...traces, halfway]);
    expect(fit.problem).toBeNull();
    expect(fit.pitch!.plusMinusM.length!).toBeLessThan(without.pitch!.plusMinusM.length! / 2);
    expect(Math.abs(fit.pitch!.size.length - 100)).toBeLessThan(fit.pitch!.plusMinusM.length!);
    // Far up an oblique frame two pixels of click error is already a metre or more on the grass.
    expect(errorAt(fit.homography!, [30, 25])).toBeLessThan(2.5);
    expect(errorAt(fit.homography!, [45, 20])).toBeLessThan(3);
  });

  it("refuses too little to go on", () => {
    const fit = fitAnchor("soccer", [], [trace("S-A-box-front", [[16.5, 13], [16.5, 23]])]);
    expect(fit.problem).toMatch(/Not enough/);
  });

});

describe("fitAnchor on an ultimate field", () => {
  const ult = FIELDS.wfdf;
  const VIEW: Mat3 = [0.006, 0.004, 0.2, -0.0005, 0.012, 0.25, 0.0004, 0.006, 1];
  const look = (at: Vec2): Vec2 => apply(VIEW, at)!;

  it("places the field from four traced lines and no marks", () => {
    const traces: AnchorTrace[] = [
      { feature: "U-sideline-1", image: [look([25, 0]), look([60, 0])] },
      { feature: "U-sideline-2", image: [look([30, 37]), look([70, 37])] },
      { feature: "U-A-goal", image: [look([18, 5]), look([18, 30])] },
      { feature: "U-B-goal", image: [look([82, 8]), look([82, 33])] },
    ];
    const fit = fitAnchor("wfdf", [], traces);
    expect(fit.problem).toBeNull();
    const q = apply(fit.homography!, look([50, 20]))!;
    expect(Math.hypot(q[0] - 50, q[1] - 20)).toBeLessThan(0.05);
  });

  it("refuses a line traced as the wrong one when the others hold the field", () => {
    // Four lines across the field fix their spacing (a homography keeps the cross-ratio of four
    // parallel lines), so calling end B's goal line its back line, and the back line its goal line, shows.
    const traces: AnchorTrace[] = [
      { feature: "U-sideline-1", image: [look([25, 0]), look([45, 0]), look([60, 0])] },
      { feature: "U-A-back", image: [look([0, 6]), look([0, 18]), look([0, 31])] },
      { feature: "U-A-goal", image: [look([18, 5]), look([18, 18]), look([18, 30])] },
      { feature: "U-B-back", image: [look([82, 8]), look([82, 20]), look([82, 33])] },
      { feature: "U-B-goal", image: [look([100, 8]), look([100, 20]), look([100, 33])] },
    ];
    const fit = fitAnchor("wfdf", [], traces);
    expect(fit.homography).toBeNull();
    expect(fit.problem).toMatch(/disagree/);
  });

  it("knows every feature's shape", () => {
    for (const f of [...features(ult), ...features(pitch)]) {
      const at: Vec2 = f.shape.kind === "line" ? f.shape.a : [f.shape.centre[0] + f.shape.r, f.shape.centre[1]];
      expect(Math.abs(offFeature(f.shape, at))).toBeLessThan(1e-9);
    }
  });
});
