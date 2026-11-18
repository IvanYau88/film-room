/**
 * Field mapping: where on the field a point in the video is, in metres.
 *
 * The coach anchors a frame by clicking at least four field landmarks (corners, goal-line cones, brick
 * marks). That gives a homography from the frame to the field. The tracker records how the drone moved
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

import type { TrackingFrame } from "./schema";

export type Vec2 = [number, number];
/** Row-major 3x3. */
export type Mat3 = [number, number, number, number, number, number, number, number, number];

export interface FieldSpec {
  id: FieldId;
  name: string;
  /** Back line to back line, metres. */
  length: number;
  width: number;
  /** Depth of each end zone. */
  endzone: number;
  /** Brick mark distance from the goal line into the playing field. */
  brick: number;
}

export const FIELD_IDS = ["wfdf", "usau"] as const;
export type FieldId = (typeof FIELD_IDS)[number];

const YARD = 0.9144;

export const FIELDS: Record<FieldId, FieldSpec> = {
  wfdf: { id: "wfdf", name: "WFDF (100 x 37 m)", length: 100, width: 37, endzone: 18, brick: 18 },
  usau: { id: "usau", name: "USA Ultimate (110 x 40 yd)", length: 110 * YARD, width: 40 * YARD, endzone: 20 * YARD, brick: 20 * YARD },
};

export const LANDMARK_IDS = [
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
] as const;
export type LandmarkId = (typeof LANDMARK_IDS)[number];

export interface Landmark {
  id: LandmarkId;
  label: string;
  at: Vec2;
}

/** The marks a coach can click, with where they are on this field. */
export function landmarks(field: FieldSpec): Landmark[] {
  const { length: L, width: W, endzone: E, brick: K } = field;
  const mid = W / 2;
  return [
    { id: "A-back-1", label: "End A back line, sideline 1 corner", at: [0, 0] },
    { id: "A-back-2", label: "End A back line, sideline 2 corner", at: [0, W] },
    { id: "A-goal-1", label: "End A goal line, sideline 1 cone", at: [E, 0] },
    { id: "A-goal-2", label: "End A goal line, sideline 2 cone", at: [E, W] },
    { id: "A-brick", label: "End A brick mark", at: [E + K, mid] },
    { id: "B-goal-1", label: "End B goal line, sideline 1 cone", at: [L - E, 0] },
    { id: "B-goal-2", label: "End B goal line, sideline 2 cone", at: [L - E, W] },
    { id: "B-back-1", label: "End B back line, sideline 1 corner", at: [L, 0] },
    { id: "B-back-2", label: "End B back line, sideline 2 corner", at: [L, W] },
    { id: "B-brick", label: "End B brick mark", at: [L - E - K, mid] },
  ];
}

export function landmarkAt(field: FieldSpec, id: LandmarkId): Vec2 {
  return landmarks(field).find((l) => l.id === id)!.at;
}

/** The field's outline and goal lines, as segments in field metres (for drawing over the video). */
export function fieldLines(field: FieldSpec): [Vec2, Vec2][] {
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
function solve(A: number[][], b: number[]): number[] | null {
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
  // Rows of the DLT system with h33 = 1, then normal equations (exact for 4 points).
  const rows: number[][] = [];
  const rhs: number[] = [];
  for (let k = 0; k < f.length; k++) {
    const [x, y] = f[k]!;
    const [u, v] = t[k]!;
    rows.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    rhs.push(u);
    rows.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    rhs.push(v);
  }
  const AtA = Array.from({ length: 8 }, (_, i) => Array.from({ length: 8 }, (_, j) => rows.reduce((s, r) => s + r[i]! * r[j]!, 0)));
  const Atb = Array.from({ length: 8 }, (_, i) => rows.reduce((s, r, k) => s + r[i]! * rhs[k]!, 0));
  const h = solve(AtA, Atb);
  if (!h || h.some((x) => !Number.isFinite(x))) return null;
  const Hn: Mat3 = [h[0]!, h[1]!, h[2]!, h[3]!, h[4]!, h[5]!, h[6]!, h[7]!, 1];
  const TtInv = invert(Tt);
  if (!TtInv) return null;
  const H = mul(TtInv, mul(Hn, Tf));
  if (Math.abs(det(H)) < 1e-12) return null;
  return scaleTo1(H);
}

function scaleTo1(H: Mat3): Mat3 {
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
  // With exactly 4 points the fit is exact; a wrong mark shows up as a fold instead (points in the wrong order).
  if (!sameOrientation(H, from)) return bad("Some marks are swapped: the field comes out folded");
  if (from.length > 4 && maxErr > MAX_ANCHOR_ERROR_M) {
    return { homography: null, maxErrorM: maxErr, problem: `The marks disagree by up to ${maxErr.toFixed(1)} m: check each one` };
  }
  return { homography: H, maxErrorM: maxErr, problem: null };
}

/** True when the homography keeps the clicked region on one side of its horizon (no fold through infinity). */
function sameOrientation(H: Mat3, pts: Vec2[]): boolean {
  const signs = pts.map(([x, y]) => Math.sign(H[6] * x + H[7] * y + H[8]));
  return signs.every((s) => s === signs[0] && s !== 0);
}

// ---- carrying an anchor through a shot ----

export interface FrameMapping {
  /** Frame (normalized) to field (metres) at this frame. */
  homography: Mat3;
  anchorId: string;
  /** Seconds between this frame and its anchor. */
  carrySec: number;
}

export interface CarryOptions {
  /** Scene cuts (file time): a chain never crosses one. */
  sceneCuts: readonly number[];
  /** Treat frames without `cam` as not moving (a hovering drone, or a run tracked without camera motion). */
  assumeStill?: boolean;
  /** Longest the drone's motion is chained from an anchor before the mapping is dropped (drift). */
  maxCarrySec?: number;
}

export const DEFAULT_MAX_CARRY_SEC = 90;

/**
 * The field mapping of every frame, carried from the nearest anchor in the same unbroken stretch of the shot.
 * `frames` must be in time order and include every processed frame of the stretches asked about (frames
 * are emitted for every processed frame when the run recorded camera motion). Null where no anchor reaches.
 */
export function carryAnchors(frames: TrackingFrame[], anchors: FieldAnchor[], options: CarryOptions): (FrameMapping | null)[] {
  const maxCarry = options.maxCarrySec ?? DEFAULT_MAX_CARRY_SEC;
  const out: (FrameMapping | null)[] = frames.map(() => null);
  const cuts = [...options.sceneCuts].sort((a, b) => a - b);
  const sceneOf = (t: number) => cuts.filter((c) => c <= t).length;

  // Stretches: runs of frames in one shot where each frame's motion from the one before is known.
  const stretches: [number, number][] = [];
  let start = 0;
  for (let k = 1; k <= frames.length; k++) {
    const broken =
      k === frames.length ||
      sceneOf(frames[k]!.t) !== sceneOf(frames[k - 1]!.t) ||
      (frames[k]!.cam == null && !options.assumeStill);
    if (broken) {
      stretches.push([start, k - 1]);
      start = k;
    }
  }

  const checked = anchors
    .map((a) => ({ a, H: checkAnchor(FIELDS[a.field], a.points).homography }))
    .filter((x): x is { a: FieldAnchor; H: Mat3 } => x.H !== null);

  const step = (k: number): Mat3 => {
    const cam = frames[k]!.cam;
    return cam ? camMatrix(cam) : IDENTITY;
  };

  for (const [s, e] of stretches) {
    const span = frames[e]!.t - frames[s]!.t;
    const slack = Math.max(0.2, span / Math.max(1, e - s));
    for (const { a, H } of checked) {
      if (a.t < frames[s]!.t - slack || a.t > frames[e]!.t + slack) continue;
      // The anchor's frame: the processed frame nearest its time.
      let ak = s;
      for (let k = s; k <= e; k++) if (Math.abs(frames[k]!.t - a.t) < Math.abs(frames[ak]!.t - a.t)) ak = k;
      const offer = (k: number, Hk: Mat3) => {
        const carry = Math.abs(frames[k]!.t - frames[ak]!.t);
        if (carry > maxCarry) return false;
        const cur = out[k];
        if (!cur || carry < cur.carrySec) out[k] = { homography: Hk, anchorId: a.id, carrySec: carry };
        return true;
      };
      offer(ak, H);
      // Forward: anchor-frame point = inv(C) * point at k, where C chains each frame's motion since the anchor.
      let C: Mat3 = IDENTITY;
      for (let k = ak + 1; k <= e; k++) {
        C = mul(step(k), C);
        const inv = invert(C);
        if (!inv || !offer(k, scaleTo1(mul(H, inv)))) break;
      }
      // Backward: a point at k moves to the anchor frame through the motions of the frames after k.
      C = IDENTITY;
      for (let k = ak - 1; k >= s; k--) {
        C = mul(C, step(k + 1));
        if (!offer(k, scaleTo1(mul(H, C)))) break;
      }
    }
  }
  return out;
}

/** Where a box's feet are: bottom centre, normalized. */
export function feet(box: readonly [number, number, number, number]): Vec2 {
  return [box[0] + box[2] / 2, box[1] + box[3]];
}
