/**
 * Field mapping: where on the field a point in the video is, in metres.
 *
 * The coach anchors a frame by clicking at least four field landmarks (corners, goal-line cones, brick
 * marks, or a soccer pitch's paint when the ultimate field has no cones). That gives a homography from the
 * frame to the field. The tracker records how the drone moved
 * between processed frames (`cam` on each frame, a homography on normalized coordinates), so the anchor's
 * homography is carried to the frames before and after it by chaining those motions. A scene cut, or a
 * frame whose motion could not be measured, ends the chain: the next flight needs its own anchor.
 *
 * Runs tracked without camera motion (`pipeline.camera_motion` absent) can still be mapped when the drone
 * hovered: `assumeStill` treats every frame of a shot as the anchor frame.
 *
 * Field coordinates: x runs along the field from end A's back line (0) to end B's back line, y across it
 * from sideline 1 (0) to sideline 2. Which end is A is the coach's choice per anchor; distances and speeds
 * do not depend on it.
 */

import type { AnchorTrace } from "./field-fit";
import type { TrackingFrame } from "./schema";

export type Vec2 = [number, number];
/** Row-major 3x3. */
export type Mat3 = [number, number, number, number, number, number, number, number, number];

export interface FieldSpec {
  id: FieldId;
  name: string;
  /**
   * `ultimate`: an ultimate field, x from end A's back line. `soccer`: a soccer pitch's paint (many ultimate
   * fields are laid out on one with no cones), x from end A's goal line; the numbers are then on the pitch.
   */
  kind: "ultimate" | "soccer";
  /** Back line to back line (soccer: goal line to goal line), metres. */
  length: number;
  width: number;
  /** Depth of each end zone (0 on a soccer pitch). */
  endzone: number;
  /** Brick mark distance from the goal line into the playing field (0 on a soccer pitch). */
  brick: number;
}

export const FIELD_IDS = ["usau", "wfdf", "soccer"] as const;
export type FieldId = (typeof FIELD_IDS)[number];

const YARD = 0.9144;

/** A soccer pitch's size, metres. Its boxes, circle and spots are the same on every full-size pitch (Laws of the Game). */
export interface PitchSize {
  length: number;
  width: number;
}

/** Used when the clicks cannot measure the pitch and the coach gave no size: the common full-size pitch. */
export const DEFAULT_PITCH: PitchSize = { length: 105, width: 68 };
/** Sizes the Laws of the Game allow for an 11-a-side pitch; a measured or given size must fall in them. */
export const PITCH_LIMITS = { length: [90, 120], width: [45, 90] } as const;

export const FIELDS: Record<FieldId, FieldSpec> = {
  wfdf: { id: "wfdf", name: "WFDF (100 x 37 m)", kind: "ultimate", length: 100, width: 37, endzone: 18, brick: 18 },
  usau: {
    id: "usau",
    name: "USA Ultimate (110 x 40 yd)",
    kind: "ultimate",
    length: 110 * YARD,
    width: 40 * YARD,
    endzone: 20 * YARD,
    brick: 20 * YARD,
  },
  soccer: { id: "soccer", name: "Soccer pitch paint", kind: "soccer", ...DEFAULT_PITCH, endzone: 0, brick: 0 },
};

/** The field an anchor was clicked on, at its pitch size when it is a soccer pitch. */
export function fieldSpec(id: FieldId, size?: PitchSize | null): FieldSpec {
  const base = FIELDS[id];
  if (base.kind !== "soccer" || !size) return base;
  return { ...base, length: size.length, width: size.width };
}

export const ULTIMATE_LANDMARK_IDS = [
  "A-back-1",
  "A-back-2",
  "A-goal-1",
  "A-goal-2",
  "A-brick",
  "B-goal-1",
  "B-goal-2",
  "B-back-1",
  "B-back-2",
  "B-brick",
  // Not every field marks its centre; where it does, it helps, being in the middle of the play.
  "mid-centre",
] as const;

export const SOCCER_LANDMARK_IDS = [
  "S-A-corner-1",
  "S-A-box-goal-1",
  "S-A-box-1",
  "S-A-six-1",
  "S-A-spot",
  "S-A-arc",
  "S-A-arc-box-1",
  "S-A-arc-box-2",
  "S-A-six-2",
  "S-A-box-2",
  "S-A-box-goal-2",
  "S-A-corner-2",
  "S-half-1",
  "S-circle-1",
  "S-centre",
  "S-circle-2",
  "S-half-2",
  "S-B-corner-1",
  "S-B-box-goal-1",
  "S-B-box-1",
  "S-B-six-1",
  "S-B-spot",
  "S-B-arc",
  "S-B-arc-box-1",
  "S-B-arc-box-2",
  "S-B-six-2",
  "S-B-box-2",
  "S-B-box-goal-2",
  "S-B-corner-2",
] as const;

export const LANDMARK_IDS = [...ULTIMATE_LANDMARK_IDS, ...SOCCER_LANDMARK_IDS] as const;
export type LandmarkId = (typeof LANDMARK_IDS)[number];

export interface Landmark {
  id: LandmarkId;
  label: string;
  at: Vec2;
}

/** Fixed soccer markings, metres (Laws of the Game, Law 1). */
export const SOCCER = {
  /** Penalty area: depth from the goal line, and half its width. */
  boxDepth: 16.5,
  boxHalf: 20.16,
  /** Goal area. */
  sixDepth: 5.5,
  sixHalf: 9.16,
  spot: 11,
  circle: 9.15,
} as const;

function soccerLandmarks(L: number, W: number): Landmark[] {
  const m = W / 2;
  const { boxDepth: bd, boxHalf: bh, sixDepth: sd, sixHalf: sh, spot, circle: r } = SOCCER;
  // Where the penalty arc (radius r about the spot) crosses the box's front edge.
  const arcHalf = Math.sqrt(r * r - (bd - spot) ** 2);
  const end = (e: "A" | "B", x: (d: number) => number): Landmark[] => [
    { id: `S-${e}-corner-1`, label: `Corner, end ${e} side 1`, at: [x(0), 0] },
    { id: `S-${e}-box-goal-1`, label: `Penalty box meets goal line, end ${e} side 1`, at: [x(0), m - bh] },
    { id: `S-${e}-box-1`, label: `Penalty box corner, end ${e} side 1`, at: [x(bd), m - bh] },
    { id: `S-${e}-six-1`, label: `Goal box corner, end ${e} side 1`, at: [x(sd), m - sh] },
    { id: `S-${e}-spot`, label: `Penalty spot, end ${e}`, at: [x(spot), m] },
    { id: `S-${e}-arc`, label: `Top of the penalty arc, end ${e}`, at: [x(spot + r), m] },
    { id: `S-${e}-arc-box-1`, label: `Penalty arc meets the box, end ${e} side 1`, at: [x(bd), m - arcHalf] },
    { id: `S-${e}-arc-box-2`, label: `Penalty arc meets the box, end ${e} side 2`, at: [x(bd), m + arcHalf] },
    { id: `S-${e}-six-2`, label: `Goal box corner, end ${e} side 2`, at: [x(sd), m + sh] },
    { id: `S-${e}-box-2`, label: `Penalty box corner, end ${e} side 2`, at: [x(bd), m + bh] },
    { id: `S-${e}-box-goal-2`, label: `Penalty box meets goal line, end ${e} side 2`, at: [x(0), m + bh] },
    { id: `S-${e}-corner-2`, label: `Corner, end ${e} side 2`, at: [x(0), W] },
  ] as Landmark[];
  return [
    ...end("A", (d) => d),
    { id: "S-half-1", label: "Halfway line meets side 1", at: [L / 2, 0] },
    { id: "S-circle-1", label: "Centre circle meets halfway line, side 1", at: [L / 2, m - r] },
    { id: "S-centre", label: "Centre spot", at: [L / 2, m] },
    { id: "S-circle-2", label: "Centre circle meets halfway line, side 2", at: [L / 2, m + r] },
    { id: "S-half-2", label: "Halfway line meets side 2", at: [L / 2, W] },
    ...end("B", (d) => L - d),
  ];
}

/** A soccer pitch's paint as segments (the circle and arcs as short chords), field metres. */
function soccerLines(L: number, W: number): [Vec2, Vec2][] {
  const m = W / 2;
  const { boxDepth: bd, boxHalf: bh, sixDepth: sd, sixHalf: sh, spot, circle: r } = SOCCER;
  const lines: [Vec2, Vec2][] = [
    [[0, 0], [L, 0]],
    [[0, W], [L, W]],
    [[0, 0], [0, W]],
    [[L, 0], [L, W]],
    [[L / 2, 0], [L / 2, W]],
  ];
  const rect = (x0: number, x1: number, y0: number, y1: number) => {
    lines.push([[x0, y0], [x1, y0]], [[x1, y0], [x1, y1]], [[x1, y1], [x0, y1]]);
  };
  rect(0, bd, m - bh, m + bh);
  rect(L, L - bd, m - bh, m + bh);
  rect(0, sd, m - sh, m + sh);
  rect(L, L - sd, m - sh, m + sh);
  const arc = (cx: number, from: number, to: number) => {
    const steps = 24;
    for (let k = 0; k < steps; k++) {
      const a = from + ((to - from) * k) / steps;
      const b = from + ((to - from) * (k + 1)) / steps;
      lines.push([
        [cx + r * Math.cos(a), m + r * Math.sin(a)],
        [cx + r * Math.cos(b), m + r * Math.sin(b)],
      ]);
    }
  };
  arc(L / 2, 0, 2 * Math.PI);
  // The penalty arc is the part of the spot's circle outside the box.
  const half = Math.acos((bd - spot) / r);
  arc(spot, -half, half);
  arc(L - spot, Math.PI - half, Math.PI + half);
  return lines;
}

/** The marks a coach can click, with where they are on this field. */
export function landmarks(field: FieldSpec): Landmark[] {
  if (field.kind === "soccer") return soccerLandmarks(field.length, field.width);
  const { length: L, width: W, endzone: E, brick: K } = field;
  const mid = W / 2;
  return [
    { id: "A-back-1", label: "End A back line, sideline 1 corner", at: [0, 0] },
    { id: "A-back-2", label: "End A back line, sideline 2 corner", at: [0, W] },
    { id: "A-goal-1", label: "End A goal line, sideline 1 cone", at: [E, 0] },
    { id: "A-goal-2", label: "End A goal line, sideline 2 cone", at: [E, W] },
    { id: "A-brick", label: "End A brick mark", at: [E + K, mid] },
    { id: "mid-centre", label: "Centre of the field (midfield mark)", at: [L / 2, mid] },
    { id: "B-goal-1", label: "End B goal line, sideline 1 cone", at: [L - E, 0] },
    { id: "B-goal-2", label: "End B goal line, sideline 2 cone", at: [L - E, W] },
    { id: "B-back-1", label: "End B back line, sideline 1 corner", at: [L, 0] },
    { id: "B-back-2", label: "End B back line, sideline 2 corner", at: [L, W] },
    { id: "B-brick", label: "End B brick mark", at: [L - E - K, mid] },
  ];
}

/** Whether a mark exists on this kind of field (ultimate marks are not on a soccer pitch, and back). */
export function hasLandmark(field: FieldSpec, id: LandmarkId): boolean {
  return (field.kind === "soccer" ? (SOCCER_LANDMARK_IDS as readonly string[]) : (ULTIMATE_LANDMARK_IDS as readonly string[])).includes(id);
}

export function landmarkAt(field: FieldSpec, id: LandmarkId): Vec2 {
  const mark = landmarks(field).find((l) => l.id === id);
  if (!mark) throw new Error(`${id} is not a mark on ${field.name}`);
  return mark.at;
}

/** The field's outline and goal lines, as segments in field metres (for drawing over the video). */
export function fieldLines(field: FieldSpec): [Vec2, Vec2][] {
  if (field.kind === "soccer") return soccerLines(field.length, field.width);
  const { length: L, width: W, endzone: E } = field;
  return [
    [[0, 0], [L, 0]],
    [[0, W], [L, W]],
    [[0, 0], [0, W]],
    [[L, 0], [L, W]],
    [[E, 0], [E, W]],
    [[L - E, 0], [L - E, W]],
  ];
}

// ---- 3x3 algebra ----

export const IDENTITY: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function mul(a: Mat3, b: Mat3): Mat3 {
  const r = new Array<number>(9).fill(0);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      r[i * 3 + j] = a[i * 3]! * b[j]! + a[i * 3 + 1]! * b[3 + j]! + a[i * 3 + 2]! * b[6 + j]!;
    }
  }
  return r as Mat3;
}

export function det(m: Mat3): number {
  const [a, b, c, d, e, f, g, h, i] = m;
  return a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
}

export function invert(m: Mat3): Mat3 | null {
  const [a, b, c, d, e, f, g, h, i] = m;
  const D = det(m);
  if (!Number.isFinite(D) || Math.abs(D) < 1e-12) return null;
  return [
    (e * i - f * h) / D,
    (c * h - b * i) / D,
    (b * f - c * e) / D,
    (f * g - d * i) / D,
    (a * i - c * g) / D,
    (c * d - a * f) / D,
    (d * h - e * g) / D,
    (b * g - a * h) / D,
    (a * e - b * d) / D,
  ];
}

/** Apply a homography; null when the point maps to infinity (behind the horizon). */
export function apply(m: Mat3, [x, y]: Vec2): Vec2 | null {
  const w = m[6] * x + m[7] * y + m[8];
  if (Math.abs(w) < 1e-9) return null;
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w];
}

/** A tracker `cam` ([h11, h12, h13, h21, h22, h23, h31, h32], h33 = 1) as a 3x3 matrix. */
export function camMatrix(cam: readonly number[]): Mat3 {
  return [cam[0]!, cam[1]!, cam[2]!, cam[3]!, cam[4]!, cam[5]!, cam[6]!, cam[7]!, 1];
}

/** Solve A x = b by Gaussian elimination with partial pivoting; null when singular. */
export function solveLinear(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r]![col]!) > Math.abs(M[piv]![col]!)) piv = r;
    if (Math.abs(M[piv]![col]!) < 1e-12) return null;
    [M[col], M[piv]] = [M[piv]!, M[col]!];
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r]![col]! / M[col]![col]!;
      for (let c = col; c <= n; c++) M[r]![c]! -= f * M[col]![c]!;
    }
  }
  return M.map((row, i) => row[n]! / row[i]!);
}

/** Similarity transform that centres points and scales their mean distance to sqrt(2) (Hartley normalization). */
function normalizer(pts: Vec2[]): Mat3 {
  const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  const d = pts.reduce((s, p) => s + Math.hypot(p[0] - cx, p[1] - cy), 0) / pts.length;
  const s = d > 0 ? Math.SQRT2 / d : 1;
  return [s, 0, -s * cx, 0, s, -s * cy, 0, 0, 1];
}

/**
 * Homography taking `from` points onto `to` points (at least 4 pairs; least squares beyond 4).
 * Null when the points are degenerate (three of four in a line, repeated points).
 */
export function solveHomography(from: Vec2[], to: Vec2[]): Mat3 | null {
  if (from.length !== to.length || from.length < 4) return null;
  const Tf = normalizer(from);
  const Tt = normalizer(to);
  const f = from.map((p) => apply(Tf, p)!);
  const t = to.map((p) => apply(Tt, p)!);
  // The DLT system with h33 = 1 as normal equations (exact for 4 points), summed row by row. Each row is given by its
  // five terms that are not 0: a field request solves this for up to a thousand frames (`blendMappings`).
  const AtA = Array.from({ length: 8 }, () => new Array<number>(8).fill(0));
  const Atb = new Array<number>(8).fill(0);
  const addRow = (at: readonly number[], terms: readonly number[], rhs: number) => {
    for (let i = 0; i < 5; i++) {
      const sums = AtA[at[i]!]!;
      for (let j = 0; j < 5; j++) sums[at[j]!]! += terms[i]! * terms[j]!;
      Atb[at[i]!]! += terms[i]! * rhs;
    }
  };
  for (let k = 0; k < f.length; k++) {
    const [x, y] = f[k]!;
    const [u, v] = t[k]!;
    addRow([0, 1, 2, 6, 7], [x, y, 1, -u * x, -u * y], u);
    addRow([3, 4, 5, 6, 7], [x, y, 1, -v * x, -v * y], v);
  }
  const h = solveLinear(AtA, Atb);
  if (!h || h.some((x) => !Number.isFinite(x))) return null;
  const Hn: Mat3 = [h[0]!, h[1]!, h[2]!, h[3]!, h[4]!, h[5]!, h[6]!, h[7]!, 1];
  const TtInv = invert(Tt);
  if (!TtInv) return null;
  const H = mul(TtInv, mul(Hn, Tf));
  if (Math.abs(det(H)) < 1e-12) return null;
  return scaleTo1(H);
}

export function scaleTo1(H: Mat3): Mat3 {
  const s = H[8];
  return Math.abs(s) > 1e-12 ? (H.map((x) => x / s) as Mat3) : H;
}

// ---- anchors ----

export interface AnchorPoint {
  landmark: LandmarkId;
  /** Where the coach clicked, normalized 0 to 1 against the video frame. */
  image: Vec2;
}

export interface FieldAnchor {
  id: string;
  /** File time of the frame the coach clicked on. */
  t: number;
  field: FieldId;
  points: AnchorPoint[];
  /** Soccer pitch size the anchor was saved with (given by the coach or measured from the clicks). */
  size?: PitchSize | null;
  /** Paint lines and curves the coach traced (`field-fit.ts`); with them the fit is stored in `homography`. */
  traces?: AnchorTrace[] | null;
  /** Frame-to-field mapping fitted when the anchor was saved from traced paint, or found by venue matching. */
  homography?: Mat3 | null;
  /** Proposed by venue matching and not accepted yet: not used for any mapping. */
  proposed?: boolean;
  match?: VenueMatch | null;
}

/** How venue matching found a proposed anchor (`tracker venue-match`). */
export interface VenueMatch {
  venue: string;
  /** Ground features that agreed with the fit. */
  inliers: number;
  /** Correlation of the paint between this frame and the venue's picture, 0 to 1. */
  alignment: number;
}

/** The field spec an anchor maps onto. */
export function anchorField(a: Pick<FieldAnchor, "field" | "size">): FieldSpec {
  return fieldSpec(a.field, a.size);
}

export interface PitchFit {
  size: PitchSize;
  /**
   * Per side: `measured` when the clicks pin it within MAX_PITCH_ERROR_M, `loose` when they lean on it but
   * less tightly (the fit is still used: it beats a guess), `default` when they do not depend on it at all.
   */
  measured: { length: PitchSideFit; width: PitchSideFit };
  /** About how far off each fitted side may be (two standard errors), metres; null for a default side. */
  plusMinusM: { length: number | null; width: number | null };
  /** Root mean square distance of the clicks from their marks at that size, metres. */
  rmsM: number | null;
}

export type PitchSideFit = "measured" | "loose" | "default" | "given";

/** How far a side is nudged to read how strongly the clicks hold it. */
const PITCH_PROBE_M = 4;
/** Clicks are never better than this (about a pixel on a 1080p frame from a usual height), metres. */
const MIN_CLICK_ERROR_M = 0.1;
/** A side counts as measured when two standard errors stay within this, metres. */
export const MAX_PITCH_ERROR_M = 3;
/**
 * Past this the clicks barely depend on a side, so the default is as good as any. Below it the fitted side
 * is used even when loose: a wrong default (105 m on a 100 m pitch) stretches every distance measured.
 */
const MAX_PITCH_FIT_M = 20;

function pitchSse(points: AnchorPoint[], L: number, W: number): number {
  const field = fieldSpec("soccer", { length: L, width: W });
  const to = points.map((p) => landmarkAt(field, p.landmark));
  const from = points.map((p) => p.image);
  const H = solveHomography(from, to);
  if (!H) return Infinity;
  let sq = 0;
  for (let k = 0; k < from.length; k++) {
    const q = apply(H, from[k]!);
    if (!q) return Infinity;
    sq += (q[0] - to[k]![0]) ** 2 + (q[1] - to[k]![1]) ** 2;
  }
  return sq;
}

/** The best size on a grid over the allowed sizes for each free side, refined to 0.1 m. */
function searchPitch(points: AnchorPoint[], free: { length: boolean; width: boolean }, fixed: PitchSize): { size: PitchSize; sse: number } {
  const range = (free: boolean, [lo, hi]: readonly [number, number], at: number, step: number): number[] => {
    if (!free) return [at];
    const out: number[] = [];
    for (let v = lo; v <= hi + 1e-9; v += step) out.push(Math.round(v * 100) / 100);
    return out;
  };
  let best = { size: fixed, sse: pitchSse(points, fixed.length, fixed.width) };
  const scan = (Ls: number[], Ws: number[]) => {
    for (const L of Ls) {
      for (const W of Ws) {
        const sse = pitchSse(points, L, W);
        if (sse < best.sse) best = { size: { length: L, width: W }, sse };
      }
    }
  };
  scan(range(free.length, PITCH_LIMITS.length, fixed.length, 1), range(free.width, PITCH_LIMITS.width, fixed.width, 1));
  const near = (free: boolean, v: number, [lo, hi]: readonly [number, number]) =>
    range(free, [Math.max(lo, v - 1), Math.min(hi, v + 1)], v, 0.1);
  const c = best.size;
  scan(near(free.length, c.length, PITCH_LIMITS.length), near(free.width, c.width, PITCH_LIMITS.width));
  return best;
}

const NOT_MEASURED = (): PitchFit => ({
  size: DEFAULT_PITCH,
  measured: { length: "default", width: "default" },
  plusMinusM: { length: null, width: null },
  rmsM: null,
});

/**
 * The soccer pitch size that best fits the clicks. Only the markings inside the pitch (boxes, circle, spots)
 * are the same size on every pitch, so the clicks measure a side only when they include those and a mark
 * whose place depends on that side (a corner, the halfway line, the far end). How well a side is held is read
 * from how fast the fit worsens as it is moved, against the clicks' own scatter. A side the clicks lean on
 * is fitted even when loosely held; one they do not depend on is the default's. Four clicks always fit
 * exactly and measure nothing.
 */
export function measurePitch(points: AnchorPoint[]): PitchFit {
  const usable = points.length >= 5 && points.every((p) => hasLandmark(FIELDS.soccer, p.landmark));
  if (!usable) return NOT_MEASURED();
  const n = points.length;
  const first = searchPitch(points, { length: true, width: true }, DEFAULT_PITCH);
  if (!Number.isFinite(first.sse)) return NOT_MEASURED();
  // Click scatter: residuals over the degrees of freedom left after the homography (8) and the two sides.
  const dof = Math.max(1, 2 * n - 10);
  const sigma = Math.max(MIN_CLICK_ERROR_M, Math.sqrt(first.sse / dof));
  const plusMinus = (side: "length" | "width"): number => {
    const at = (d: number) => {
      const s = { ...first.size, [side]: first.size[side] + d };
      return pitchSse(points, s.length, s.width);
    };
    // SSE grows about as k * d^2 near the best size; one standard error is sigma / sqrt(k).
    const k = ((at(-PITCH_PROBE_M) + at(PITCH_PROBE_M)) / 2 - first.sse) / PITCH_PROBE_M ** 2;
    return k > 0 && Number.isFinite(k) ? (2 * sigma) / Math.sqrt(k) : Infinity;
  };
  const pm = { length: plusMinus("length"), width: plusMinus("width") };
  const grade = (v: number): PitchSideFit => (v <= MAX_PITCH_ERROR_M ? "measured" : v <= MAX_PITCH_FIT_M ? "loose" : "default");
  const measured = { length: grade(pm.length), width: grade(pm.width) };
  const fitted = { length: measured.length !== "default", width: measured.width !== "default" };
  const plusMinusM = { length: fitted.length ? pm.length : null, width: fitted.width ? pm.width : null };
  const rms = (sse: number) => (Number.isFinite(sse) ? Math.sqrt(sse / n) : null);
  if (fitted.length && fitted.width) return { size: first.size, measured, plusMinusM, rmsM: rms(first.sse) };
  const fixed: PitchSize = {
    length: fitted.length ? first.size.length : DEFAULT_PITCH.length,
    width: fitted.width ? first.size.width : DEFAULT_PITCH.width,
  };
  const again = searchPitch(points, fitted, fixed);
  return { size: again.size, measured, plusMinusM, rmsM: rms(again.sse) };
}

export interface AnchorCheck {
  /** Frame (normalized) to field (metres), when the points are usable. */
  homography: Mat3 | null;
  /** Largest distance, in metres, between a clicked landmark mapped back to the field and where it should be. */
  maxErrorM: number | null;
  problem: string | null;
}

/** Most a clicked landmark may land from its true place before the anchor is refused (with 5 or more points). */
export const MAX_ANCHOR_ERROR_M = 3;

function collinear(a: Vec2, b: Vec2, c: Vec2, tol: number): boolean {
  return Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) <= tol;
}

/** Whether clicked points make a usable anchor, with its homography and how well the points agree. */
export function checkAnchor(field: FieldSpec, points: AnchorPoint[]): AnchorCheck {
  const bad = (problem: string): AnchorCheck => ({ homography: null, maxErrorM: null, problem });
  if (points.length < 4) return bad("Click at least 4 field marks");
  if (new Set(points.map((p) => p.landmark)).size !== points.length) return bad("Each field mark can be clicked only once");
  if (!points.every((p) => hasLandmark(field, p.landmark))) return bad(`Some marks are not on ${field.name}`);
  const to = points.map((p) => landmarkAt(field, p.landmark));
  const from = points.map((p) => p.image);
  // The field marks must not all sit on one line, or the mapping is undetermined.
  let spread = false;
  for (let i = 0; i < to.length && !spread; i++)
    for (let j = i + 1; j < to.length && !spread; j++)
      for (let k = j + 1; k < to.length && !spread; k++) if (!collinear(to[i]!, to[j]!, to[k]!, 1)) spread = true;
  if (!spread) return bad("The marks are all on one line: add one off that line");
  for (let i = 0; i < from.length; i++) {
    for (let j = i + 1; j < from.length; j++) {
      if (Math.hypot(from[i]![0] - from[j]![0], from[i]![1] - from[j]![1]) < 0.005) return bad("Two clicks are on the same spot");
    }
  }
  const H = solveHomography(from, to);
  if (!H) return bad("These clicks do not fit a flat field: check each mark");
  let maxErr = 0;
  for (let k = 0; k < from.length; k++) {
    const p = apply(H, from[k]!);
    if (!p) return bad("These clicks do not fit a flat field: check each mark");
    maxErr = Math.max(maxErr, Math.hypot(p[0] - to[k]![0], p[1] - to[k]![1]));
  }
  // Exactly 4 points always fit, so a wrong mark shows up as a fold instead (points in the wrong order). A fold
  // whose horizon runs through the middle of the clicks has no steady solution: it comes out missing its own clicks.
  if (!sameOrientation(H, from) || (from.length === 4 && maxErr > MIN_CLICK_ERROR_M)) {
    return bad("Some marks are swapped: the field comes out folded");
  }
  if (from.length > 4 && maxErr > MAX_ANCHOR_ERROR_M) {
    return { homography: null, maxErrorM: maxErr, problem: `The marks disagree by up to ${maxErr.toFixed(1)} m: check each one` };
  }
  return { homography: H, maxErrorM: maxErr, problem: null };
}

/** Which side of the homography's horizon a point is on; 0 on it. */
const horizonSide = (H: Mat3, [x, y]: Vec2) => Math.sign(H[6] * x + H[7] * y + H[8]);

/** True when the homography keeps the clicked region on one side of its horizon (no fold through infinity). */
export function sameOrientation(H: Mat3, pts: Vec2[]): boolean {
  const signs = pts.map((p) => horizonSide(H, p));
  return signs.every((s) => s === signs[0] && s !== 0);
}

// ---- carrying an anchor through a shot ----

export interface FrameMapping {
  /** Frame (normalized) to field (metres) at this frame. */
  homography: Mat3;
  /** The anchor it came from: the nearer one when two were blended (`blendMappings`; both are on one field). */
  anchorId: string;
  /** Seconds between this frame and its anchor (the nearer one when blended). */
  carrySec: number;
}

export interface CarryOptions {
  /** Scene cuts (file time): a chain never crosses one. */
  sceneCuts: readonly number[];
  /** Treat frames without `cam` as not moving (a hovering drone, or a run tracked without camera motion). */
  assumeStill?: boolean;
  /** Longest the drone's motion is chained from an anchor before the mapping is dropped (drift). */
  maxCarrySec?: number;
  /**
   * Only frames between these times are answered, null elsewhere: a request reads minutes either side to carry
   * anchors through and needs a few seconds of mappings, which are most of the work.
   */
  wanted?: readonly [number, number];
}

export const DEFAULT_MAX_CARRY_SEC = 90;

/** An anchor this far outside a stretch's frames (or one frame, when they are farther apart) still counts for it. */
export const ANCHOR_SLACK_SEC = 0.2;

/**
 * Two anchors that disagree by more than this (median over the ground in view, metres) are not blended: one of
 * them is wrong, and mixing would spread its error over the whole stretch. The nearer one is used, as without a
 * second anchor.
 */
export const MAX_BLEND_GAP_M = 8;

/** Ground points of the picture compared and refitted when blending: a grid over the frame. */
const BLEND_GRID: Vec2[] = [0.05, 0.275, 0.5, 0.725, 0.95].flatMap((y) => [0.05, 0.275, 0.5, 0.725, 0.95].map((x): Vec2 => [x, y]));
/** Points mapped farther than this outside the field (metres) are sky, stands or a mapping blown up: left out. */
export const BLEND_REACH_M = 60;
/** Fewer ground points in view of both mappings than this do not settle a blend. */
export const MIN_BLEND_POINTS = 6;

/**
 * A frame reached by an anchor before it and one after it: the two mappings mixed, the nearer one weighing more,
 * so the mapping slides from one anchor to the other through the stretch instead of jumping halfway, and the
 * drift the camera motion piles up is shared out between them. Each anchor's mapping is exact at its own frame,
 * and the carried one wanders as the motion errors add up; weighing by time spreads the difference evenly.
 * Null when they cannot be mixed (other fields, too few ground points in view, or they disagree by more than
 * `MAX_BLEND_GAP_M`): the caller keeps the nearer one.
 */
export function blendMappings(early: FrameMapping, late: FrameMapping, field: FieldSpec): Mat3 | null {
  const total = early.carrySec + late.carrySec;
  if (total <= 0) return null;
  const w = early.carrySec / total; // weight of the later anchor
  // As `sameOrientation` with the middle of the picture.
  const earlySide = horizonSide(early.homography, [0.5, 0.5]);
  const lateSide = horizonSide(late.homography, [0.5, 0.5]);
  if (earlySide === 0 || lateSide === 0) return null;
  const inReach = ([x, y]: Vec2) =>
    x > -BLEND_REACH_M && x < field.length + BLEND_REACH_M && y > -BLEND_REACH_M && y < field.width + BLEND_REACH_M;
  const from: Vec2[] = [];
  const to: Vec2[] = [];
  const gaps: number[] = [];
  for (const p of BLEND_GRID) {
    if (horizonSide(early.homography, p) !== earlySide || horizonSide(late.homography, p) !== lateSide) continue;
    const a = apply(early.homography, p);
    const b = apply(late.homography, p);
    if (!a || !b || !inReach(a) || !inReach(b)) continue;
    from.push(p);
    to.push([a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w]);
    gaps.push(Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  if (from.length < MIN_BLEND_POINTS) return null;
  gaps.sort((x, y) => x - y);
  if (gaps[Math.floor(gaps.length / 2)]! > MAX_BLEND_GAP_M) return null;
  const H = solveHomography(from, to);
  return H && sameOrientation(H, from) ? H : null;
}

/**
 * The field mapping of every frame, carried from the nearest anchor in the same unbroken stretch of the shot.
 * `frames` must be in time order and include every processed frame of the stretches asked about (frames
 * are emitted for every processed frame when the run recorded camera motion). Null where no anchor reaches.
 */
export function carryAnchors(frames: TrackingFrame[], anchors: FieldAnchor[], options: CarryOptions): (FrameMapping | null)[] {
  const maxCarry = options.maxCarrySec ?? DEFAULT_MAX_CARRY_SEC;
  const [wantedFrom, wantedTo] = options.wanted ?? [-Infinity, Infinity];
  // Per frame, the nearest anchor at or before it and the nearest one after it.
  const early: (FrameMapping | null)[] = frames.map(() => null);
  const late: (FrameMapping | null)[] = frames.map(() => null);
  const cuts = [...options.sceneCuts].sort((a, b) => a - b);
  const shotOf = (t: number) => cuts.filter((c) => c <= t).length;
  let scene = 0;
  const scenes = frames.map(({ t }) => {
    while (scene < cuts.length && cuts[scene]! <= t) scene++;
    return scene;
  });

  // Stretches: runs of frames in one shot where each frame's motion from the one before is known.
  const stretches: [number, number][] = [];
  let start = 0;
  for (let k = 1; k <= frames.length; k++) {
    const broken =
      k === frames.length ||
      scenes[k] !== scenes[k - 1] ||
      (frames[k]!.cam == null && !options.assumeStill);
    if (broken) {
      stretches.push([start, k - 1]);
      start = k;
    }
  }

  // Fitted when a stretch first uses it: most of a film's anchors are far from the frames asked about.
  const fitted = new Map<FieldAnchor, Mat3 | null>();
  const fit = (a: FieldAnchor): Mat3 | null => {
    if (!fitted.has(a)) fitted.set(a, a.homography ?? checkAnchor(anchorField(a), a.points).homography);
    return fitted.get(a)!;
  };

  const step = (k: number): Mat3 => {
    const cam = frames[k]!.cam;
    return cam ? camMatrix(cam) : IDENTITY;
  };

  for (const [s, e] of stretches) {
    const span = frames[e]!.t - frames[s]!.t;
    // An anchor may sit between two processed frames, but only of its own shot: the next one is another view.
    const slack = Math.max(ANCHOR_SLACK_SEC, span / Math.max(1, e - s));
    for (const a of anchors) {
      if (a.t < frames[s]!.t - slack || a.t > frames[e]!.t + slack || shotOf(a.t) !== scenes[s]) continue;
      const H = fit(a);
      if (!H) continue;
      // The anchor's frame: the processed frame nearest its time.
      let ak = s;
      for (let k = s; k <= e; k++) if (Math.abs(frames[k]!.t - a.t) < Math.abs(frames[ak]!.t - a.t)) ak = k;
      const offer = (k: number, mapping: () => Mat3) => {
        const carry = Math.abs(frames[k]!.t - frames[ak]!.t);
        if (carry > maxCarry) return false;
        if (frames[k]!.t < wantedFrom || frames[k]!.t > wantedTo) return true;
        const side = ak <= k ? early : late;
        const cur = side[k];
        if (!cur || carry < cur.carrySec) side[k] = { homography: mapping(), anchorId: a.id, carrySec: carry };
        return true;
      };
      offer(ak, () => H);
      // Forward: anchor-frame point = inv(C) * point at k, where C chains each frame's motion since the anchor.
      let C: Mat3 = IDENTITY;
      for (let k = ak + 1; k <= e && frames[k]!.t <= wantedTo; k++) {
        C = mul(step(k), C);
        const inv = invert(C);
        if (!inv || !offer(k, () => scaleTo1(mul(H, inv)))) break;
      }
      // Backward: a point at k moves to the anchor frame through the motions of the frames after k.
      C = IDENTITY;
      for (let k = ak - 1; k >= s && frames[k]!.t >= wantedFrom; k--) {
        C = mul(C, step(k + 1));
        if (!offer(k, () => scaleTo1(mul(H, C)))) break;
      }
    }
  }

  const fieldOf = new Map(anchors.map((a) => [a.id, a]));
  return frames.map((_, k) => {
    const e = early[k] ?? null;
    const l = late[k] ?? null;
    if (!e || !l) return e ?? l;
    const nearer = e.carrySec <= l.carrySec ? e : l;
    const ea = fieldOf.get(e.anchorId)!;
    const la = fieldOf.get(l.anchorId)!;
    const sameField = ea.field === la.field && (ea.size?.length ?? 0) === (la.size?.length ?? 0) && (ea.size?.width ?? 0) === (la.size?.width ?? 0);
    const H = sameField ? blendMappings(e, l, anchorField(ea)) : null;
    return H ? { ...nearer, homography: H } : nearer;
  });
}

/** Where a box's feet are: bottom centre, normalized. */
export function feet(box: readonly [number, number, number, number]): Vec2 {
  return [box[0] + box[2] / 2, box[1] + box[3]];
}

/**
 * Whether a picture-to-field mapping turns the picture over: which sideline is "sideline 1" depends on how
 * the anchor was clicked, so some mappings are mirror images of what the camera sees. Read from the sign of
 * the mapping's local area change at the middle of the picture (picture and map both run x right, y down).
 */
export function mirrors(h: Mat3, at: Vec2 = [0.5, 0.6]): boolean {
  const e = 0.01;
  const o = apply(h, at);
  const dx = apply(h, [at[0] + e, at[1]]);
  const dy = apply(h, [at[0], at[1] + e]);
  if (!o || !dx || !dy) return false;
  const a = [dx[0] - o[0], dx[1] - o[1]];
  const b = [dy[0] - o[0], dy[1] - o[1]];
  return a[0]! * b[1]! - a[1]! * b[0]! < 0;
}

/**
 * A picture point on the map: the field point, turned back over (across the field) when the mapping mirrors
 * the picture, so the map always has the camera's left on the left.
 */
export function onMapPoint(h: Mat3, xy: Vec2, field: FieldSpec, mirrored: boolean): Vec2 | null {
  const at = apply(h, xy);
  if (!at) return null;
  return mirrored ? [at[0], field.width - at[1]] : at;
}

// ---- drawing a mapping on the picture ----

/** Steps along each field line, so a line that leaves the picture or bends at the horizon is cut cleanly. */
const LINE_STEPS = 24;

/**
 * The field's lines as they should appear in the frame, normalized, for checking a mapping by eye: if they
 * no longer sit on the painted lines, the drone's motion has drifted and the coach should anchor again.
 */
export function projectFieldLines(mapping: FrameMapping, field: FieldSpec): [Vec2, Vec2][] {
  const toImage = invert(mapping.homography);
  if (!toImage) return [];
  const out: [Vec2, Vec2][] = [];
  // A homography's overall sign is arbitrary: the side the picture's centre is on is the side in front.
  const centre = apply(mapping.homography, [0.5, 0.5]);
  if (!centre) return [];
  const front = Math.sign(toImage[6] * centre[0] + toImage[7] * centre[1] + toImage[8]);
  const inView = ([x, y]: Vec2) => x >= -0.5 && x <= 1.5 && y >= -0.5 && y <= 1.5;
  for (const [a, b] of fieldLines(field)) {
    let prev: Vec2 | null = null;
    for (let s = 0; s <= LINE_STEPS; s++) {
      const f: Vec2 = [a[0] + ((b[0] - a[0]) * s) / LINE_STEPS, a[1] + ((b[1] - a[1]) * s) / LINE_STEPS];
      // Points behind the camera project with a flipped sign: drop them rather than draw across the picture.
      const w = toImage[6] * f[0] + toImage[7] * f[1] + toImage[8];
      const p = w * front > 0 ? apply(toImage, f) : null;
      const cur = p && inView(p) ? p : null;
      if (prev && cur) out.push([round(prev), round(cur)]);
      prev = cur;
    }
  }
  return out;
}

/**
 * Where the mapping puts each of the field's marks in the frame (normalized), for the marks in the picture:
 * "Adjust here" starts an anchor with them placed, so the coach drags only the one that is off its cone.
 */
export function projectLandmarks(mapping: FrameMapping, field: FieldSpec): AnchorPoint[] {
  const toImage = invert(mapping.homography);
  const centre = apply(mapping.homography, [0.5, 0.5]);
  if (!toImage || !centre) return [];
  const front = Math.sign(toImage[6] * centre[0] + toImage[7] * centre[1] + toImage[8]);
  const out: AnchorPoint[] = [];
  for (const l of landmarks(field)) {
    const w = toImage[6] * l.at[0] + toImage[7] * l.at[1] + toImage[8];
    const p = w * front > 0 ? apply(toImage, l.at) : null;
    if (p && p[0] >= 0 && p[0] <= 1 && p[1] >= 0 && p[1] <= 1) out.push({ landmark: l.id, image: round(p) });
  }
  return out;
}

const round = ([x, y]: Vec2): Vec2 => [Math.round(x * 1e4) / 1e4, Math.round(y * 1e4) / 1e4];
