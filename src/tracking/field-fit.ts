/**
 * Anchoring a frame from the field's paint: lines, arcs and circles traced by the coach, with or without
 * clicked marks.
 *
 * Many fields have too few clickable marks in view: an ultimate field on a soccer pitch shows a box edge,
 * the penalty arc and the centre circle, and maybe one cone. A traced feature constrains the mapping
 * without the coach saying exactly which point of it they clicked: every traced point, mapped onto the
 * field, must land on that line or circle. Together with any clicked marks the homography (and, on a
 * soccer pitch, its length and width when the clicks reach them) is fitted by least squares.
 *
 * Fitting: a homography is linear in its first six entries once its last row (the horizon) is fixed, so
 * for each of a grid of horizons the marks and lines give a linear first guess; Levenberg-Marquardt then
 * refines all of it, circles included, and the best fit wins.
 */

import {
  DEFAULT_PITCH,
  FIELDS,
  fieldSpec,
  hasLandmark,
  landmarkAt,
  PITCH_LIMITS,
  sameOrientation,
  SOCCER,
  solveLinear,
  type AnchorPoint,
  type FieldId,
  type FieldSpec,
  type Mat3,
  type PitchFit,
  type PitchSideFit,
  type PitchSize,
  type Vec2,
} from "./field";

export const SOCCER_FEATURE_IDS = [
  "S-touchline-1",
  "S-touchline-2",
  "S-A-goal-line",
  "S-A-box-front",
  "S-A-box-side-1",
  "S-A-box-side-2",
  "S-A-six-front",
  "S-A-arc",
  "S-halfway",
  "S-centre-circle",
  "S-B-goal-line",
  "S-B-box-front",
  "S-B-box-side-1",
  "S-B-box-side-2",
  "S-B-six-front",
  "S-B-arc",
] as const;

export const ULTIMATE_FEATURE_IDS = ["U-sideline-1", "U-sideline-2", "U-A-back", "U-A-goal", "U-mid", "U-B-goal", "U-B-back"] as const;

export const FEATURE_IDS = [...SOCCER_FEATURE_IDS, ...ULTIMATE_FEATURE_IDS] as const;
export type FeatureId = (typeof FEATURE_IDS)[number];

export type Shape = { kind: "line"; a: Vec2; b: Vec2 } | { kind: "circle"; centre: Vec2; r: number };

export interface Feature {
  id: FeatureId;
  label: string;
  shape: Shape;
}

/** A painted line or curve the coach traced: a few clicks anywhere along it. */
export interface AnchorTrace {
  feature: FeatureId;
  /** Normalized 0 to 1 against the video frame. */
  image: Vec2[];
}

/** Fewest clicks along a traced line, and along a traced circle or arc. */
export const MIN_LINE_CLICKS = 2;
export const MIN_CIRCLE_CLICKS = 3;

/** The lines and curves a coach can trace on this field. */
export function features(field: FieldSpec): Feature[] {
  const { length: L, width: W } = field;
  const line = (id: FeatureId, label: string, a: Vec2, b: Vec2): Feature => ({ id, label, shape: { kind: "line", a, b } });
  if (field.kind === "ultimate") {
    const E = field.endzone;
    return [
      line("U-sideline-1", "Sideline 1", [0, 0], [L, 0]),
      line("U-sideline-2", "Sideline 2", [0, W], [L, W]),
      line("U-A-back", "End A back line", [0, 0], [0, W]),
      line("U-A-goal", "End A goal line", [E, 0], [E, W]),
      line("U-mid", "Midfield line (where the field has one)", [L / 2, 0], [L / 2, W]),
      line("U-B-goal", "End B goal line", [L - E, 0], [L - E, W]),
      line("U-B-back", "End B back line", [L, 0], [L, W]),
    ];
  }
  const m = W / 2;
  const { boxDepth: bd, boxHalf: bh, sixDepth: sd, spot, circle: r } = SOCCER;
  const end = (e: "A" | "B", x: (d: number) => number): Feature[] => [
    line(`S-${e}-goal-line`, `Goal line, end ${e}`, [x(0), 0], [x(0), W]),
    line(`S-${e}-box-front`, `Penalty box front (18-yard line), end ${e}`, [x(bd), m - bh], [x(bd), m + bh]),
    line(`S-${e}-box-side-1`, `Penalty box side, end ${e} side 1`, [x(0), m - bh], [x(bd), m - bh]),
    line(`S-${e}-box-side-2`, `Penalty box side, end ${e} side 2`, [x(0), m + bh], [x(bd), m + bh]),
    line(`S-${e}-six-front`, `Goal box front, end ${e}`, [x(sd), m - SOCCER.sixHalf], [x(sd), m + SOCCER.sixHalf]),
    { id: `S-${e}-arc`, label: `Penalty arc, end ${e}`, shape: { kind: "circle", centre: [x(spot), m], r } },
  ];
  return [
    line("S-touchline-1", "Touchline, side 1", [0, 0], [L, 0]),
    line("S-touchline-2", "Touchline, side 2", [0, W], [L, W]),
    ...end("A", (d) => d),
    line("S-halfway", "Halfway line", [L / 2, 0], [L / 2, W]),
    { id: "S-centre-circle", label: "Centre circle", shape: { kind: "circle", centre: [L / 2, m], r } },
    ...end("B", (d) => L - d),
  ];
}

export function hasFeature(field: FieldSpec, id: FeatureId): boolean {
  return (field.kind === "soccer" ? (SOCCER_FEATURE_IDS as readonly string[]) : (ULTIMATE_FEATURE_IDS as readonly string[])).includes(id);
}

/** Signed distance (metres) from a field point to a feature: off a line, or off a circle's rim. */
export function offFeature(shape: Shape, [x, y]: Vec2): number {
  if (shape.kind === "circle") return Math.hypot(x - shape.centre[0], y - shape.centre[1]) - shape.r;
  const [ax, ay] = shape.a;
  const dx = shape.b[0] - ax;
  const dy = shape.b[1] - ay;
  const n = Math.hypot(dx, dy);
  return ((x - ax) * dy - (y - ay) * dx) / n;
}

// ---- which pitch sides the marks can reach ----

/** Touchline-side marks and features: their place across the pitch depends on its width. */
const SIDE = /touchline|corner|half-[12]|box-goal|^S-half-/;

/**
 * Which pitch sides to fit. The length can show only when the marks span two of: end A, the centre, end
 * B. The width only when a touchline-side mark comes with one placed from the middle (boxes, circle,
 * spots), since those are the same size on every pitch. Whether the fit really holds a side is checked
 * afterwards from its curvature.
 */
function reachable(ids: string[]): { length: boolean; width: boolean } {
  const xs = new Set<string>();
  for (const id of ids) {
    if (id.includes("-A-")) xs.add("A");
    else if (id.includes("-B-")) xs.add("B");
    else if (/half|centre|circle/.test(id)) xs.add("mid");
  }
  const side = ids.some((id) => SIDE.test(id));
  const middle = ids.some((id) => !SIDE.test(id));
  return { length: xs.size >= 2, width: side && middle };
}

// ---- the fit ----

export interface FitResult {
  /** Frame (normalized) to field (metres), when the marks are usable. */
  homography: Mat3 | null;
  /** The soccer pitch size used (null on an ultimate field). */
  pitch: PitchFit | null;
  /** Root mean square distance of the clicks from their marks and lines, metres. */
  rmsM: number | null;
  /** Largest such distance, metres. */
  maxErrorM: number | null;
  problem: string | null;
}

/** Most a click may land from its mark or line before the fit is refused, metres. */
export const MAX_FIT_ERROR_M = 3;
const MIN_CLICK_ERROR_M = 0.1;
export const MAX_PITCH_ERROR_M = 3;
const MAX_PITCH_FIT_M = 25;

interface Problem {
  field: FieldId;
  points: AnchorPoint[];
  traces: AnchorTrace[];
  free: { length: boolean; width: boolean };
  fixed: PitchSize;
}

/** Parameters: the homography's 8 free entries (h33 = 1), then the free pitch sides. */
function unpack(p: number[], pr: Problem): { H: Mat3; size: PitchSize } {
  const H: Mat3 = [p[0]!, p[1]!, p[2]!, p[3]!, p[4]!, p[5]!, p[6]!, p[7]!, 1];
  let k = 8;
  const length = pr.free.length ? p[k++]! : pr.fixed.length;
  const width = pr.free.width ? p[k++]! : pr.fixed.width;
  return { H, size: { length, width } };
}

function mapPoint(H: Mat3, [u, v]: Vec2): Vec2 | null {
  const w = H[6] * u + H[7] * v + H[8];
  if (Math.abs(w) < 1e-9) return null;
  return [(H[0] * u + H[1] * v + H[2]) / w, (H[3] * u + H[4] * v + H[5]) / w];
}

/** Every click's miss in metres: two numbers per mark, one per traced point. Pitch sides out of bounds cost a lot. */
function residuals(p: number[], pr: Problem): number[] {
  const { H, size } = unpack(p, pr);
  const field = fieldSpec(pr.field, FIELDS[pr.field].kind === "soccer" ? size : null);
  const shapes = new Map(features(field).map((f) => [f.id, f.shape]));
  const out: number[] = [];
  const BIG = 1e3;
  for (const pt of pr.points) {
    const q = mapPoint(H, pt.image);
    const at = landmarkAt(field, pt.landmark);
    if (!q) out.push(BIG, BIG);
    else out.push(q[0] - at[0], q[1] - at[1]);
  }
  for (const tr of pr.traces) {
    const shape = shapes.get(tr.feature)!;
    for (const im of tr.image) {
      const q = mapPoint(H, im);
      out.push(q ? offFeature(shape, q) : BIG);
    }
  }
  const bound = (v: number, [lo, hi]: readonly [number, number]) => (v < lo ? (lo - v) * 10 : v > hi ? (v - hi) * 10 : 0);
  if (pr.free.length) out.push(bound(size.length, PITCH_LIMITS.length));
  if (pr.free.width) out.push(bound(size.width, PITCH_LIMITS.width));
  return out;
}

const sumSq = (r: number[]) => r.reduce((s, x) => s + x * x, 0);

function jacobian(p: number[], pr: Problem, r0: number[]): number[][] {
  const J: number[][] = r0.map(() => new Array<number>(p.length).fill(0));
  for (let j = 0; j < p.length; j++) {
    const h = j >= 8 ? 1e-3 : j >= 6 ? 1e-6 * Math.max(1, Math.abs(p[j]!)) : 1e-5 * Math.max(1, Math.abs(p[j]!));
    const up = [...p];
    const dn = [...p];
    up[j]! += h;
    dn[j]! -= h;
    const ru = residuals(up, pr);
    const rd = residuals(dn, pr);
    for (let i = 0; i < r0.length; i++) J[i]![j] = (ru[i]! - rd[i]!) / (2 * h);
  }
  return J;
}

function normalEquations(J: number[][], r: number[]): { JtJ: number[][]; Jtr: number[] } {
  const n = J[0]?.length ?? 0;
  const JtJ = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const Jtr = new Array<number>(n).fill(0);
  for (let i = 0; i < J.length; i++) {
    const row = J[i]!;
    for (let a = 0; a < n; a++) {
      Jtr[a]! += row[a]! * r[i]!;
      for (let b = a; b < n; b++) JtJ[a]![b]! += row[a]! * row[b]!;
    }
  }
  for (let a = 0; a < n; a++) for (let b = 0; b < a; b++) JtJ[a]![b] = JtJ[b]![a]!;
  return { JtJ, Jtr };
}

/** Levenberg-Marquardt from p0. */
function refine(p0: number[], pr: Problem, iterations = 60): { p: number[]; cost: number } {
  let p = [...p0];
  let r = residuals(p, pr);
  let cost = sumSq(r);
  let lambda = 1e-3;
  for (let it = 0; it < iterations; it++) {
    const J = jacobian(p, pr, r);
    const { JtJ, Jtr } = normalEquations(J, r);
    let improved = false;
    for (let tries = 0; tries < 8; tries++) {
      const A = JtJ.map((row, i) => row.map((v, j) => (i === j ? v * (1 + lambda) + 1e-12 : v)));
      const step = solveLinear(
        A,
        Jtr.map((x) => -x),
      );
      if (!step) {
        lambda *= 10;
        continue;
      }
      const cand = p.map((v, i) => v + step[i]!);
      const rc = residuals(cand, pr);
      const cc = sumSq(rc);
      if (Number.isFinite(cc) && cc < cost) {
        const gain = cost - cc;
        p = cand;
        r = rc;
        cost = cc;
        lambda = Math.max(1e-9, lambda / 3);
        improved = true;
        if (gain < 1e-10 * (1 + cost)) return { p, cost };
        break;
      }
      lambda *= 8;
    }
    if (!improved) break;
  }
  return { p, cost };
}

/**
 * First guesses. With the homography's last row fixed (the horizon), each mark gives two equations and
 * each point traced on a line one equation that are linear in the other six entries; circles are left
 * to the refinement. A little ridge keeps an underdetermined guess (too few lines) finite.
 */
function guesses(pr: Problem): number[][] {
  const field = fieldSpec(pr.field, pr.fixed);
  const shapes = new Map(features(field).map((f) => [f.id, f.shape]));
  const out: number[][] = [];
  // Horizons (where the homography's denominator is zero) through (0.5, v0) with slope k, above, inside
  // or below the frame, plus none at all.
  const horizons = [-6, -3, -1.6, -0.9, -0.5, -0.25, -0.1, 0.05, 0.15, 1.6, 3];
  const slopes = [-1.5, -0.75, 0, 0.75, 1.5];
  const H78: [number, number][] = [[0, 0]];
  for (const v0 of horizons) {
    for (const k of slopes) {
      // v = v0 + k (u - 0.5)  =>  k u - v + (v0 - 0.5 k) = 0, scaled so the constant is 1.
      const c = v0 - 0.5 * k;
      if (Math.abs(c) < 1e-6) continue;
      H78.push([k / c, -1 / c]);
    }
  }
  for (const [h7, h8] of H78) {
    const A: number[][] = [];
    const b: number[] = [];
    const w = (u: number, v: number) => h7 * u + h8 * v + 1;
    for (const pt of pr.points) {
      const [u, v] = pt.image;
      const [x, y] = landmarkAt(field, pt.landmark);
      A.push([u, v, 1, 0, 0, 0]);
      b.push(x * w(u, v));
      A.push([0, 0, 0, u, v, 1]);
      b.push(y * w(u, v));
    }
    for (const tr of pr.traces) {
      const shape = shapes.get(tr.feature)!;
      if (shape.kind !== "line") continue;
      // Normal form n . X = c of the field line.
      const dx = shape.b[0] - shape.a[0];
      const dy = shape.b[1] - shape.a[1];
      const len = Math.hypot(dx, dy);
      const nx = dy / len;
      const ny = -dx / len;
      const c = nx * shape.a[0] + ny * shape.a[1];
      for (const [u, v] of tr.image) {
        A.push([nx * u, nx * v, nx, ny * u, ny * v, ny]);
        b.push(c * w(u, v));
      }
    }
    if (A.length === 0) continue;
    const AtA = Array.from({ length: 6 }, (_, i) => Array.from({ length: 6 }, (_, j) => A.reduce((s, r) => s + r[i]! * r[j]!, 0)));
    const Atb = Array.from({ length: 6 }, (_, i) => A.reduce((s, r, k) => s + r[i]! * b[k]!, 0));
    const scale = Math.max(1e-9, ...AtA.map((r, i) => r[i]!));
    for (let i = 0; i < 6; i++) AtA[i]![i]! += 1e-6 * scale;
    const h = solveLinear(AtA, Atb);
    if (!h || h.some((x) => !Number.isFinite(x))) continue;
    const p = [...h, h7, h8];
    if (pr.free.length) p.push(pr.fixed.length);
    if (pr.free.width) p.push(pr.fixed.width);
    out.push(p);
  }
  return out;
}

/** Clicked image points of an anchor (marks and traces). */
function allClicks(points: AnchorPoint[], traces: AnchorTrace[]): Vec2[] {
  return [...points.map((p) => p.image), ...traces.flatMap((t) => t.image)];
}

/** How many independent numbers the clicks give: two per mark, at most two per line, at most five per circle. */
function constraintCount(points: AnchorPoint[], traces: AnchorTrace[], field: FieldSpec): number {
  const shapes = new Map(features(field).map((f) => [f.id, f.shape]));
  let n = points.length * 2;
  for (const t of traces) n += Math.min(t.image.length, shapes.get(t.feature)?.kind === "circle" ? 5 : 2);
  return n;
}

/**
 * The homography from clicked marks and traced paint, and the soccer pitch size when the clicks can
 * measure it and the coach gave none. Refused (with the reason) when the clicks are too few, contradict
 * each other by more than MAX_FIT_ERROR_M, or fold the field.
 */
export function fitAnchor(fieldId: FieldId, points: AnchorPoint[], traces: AnchorTrace[], size?: PitchSize | null): FitResult {
  const bad = (problem: string): FitResult => ({ homography: null, pitch: null, rmsM: null, maxErrorM: null, problem });
  const base = FIELDS[fieldId];
  const soccer = base.kind === "soccer";
  if (new Set(points.map((p) => p.landmark)).size !== points.length) return bad("Each field mark can be clicked only once");
  if (new Set(traces.map((t) => t.feature)).size !== traces.length) return bad("Each line can be traced only once");
  if (!points.every((p) => hasLandmark(base, p.landmark))) return bad(`Some marks are not on ${base.name}`);
  if (!traces.every((t) => hasFeature(base, t.feature))) return bad(`Some lines are not on ${base.name}`);
  for (const t of traces) {
    const circle = features(base).find((f) => f.id === t.feature)!.shape.kind === "circle";
    if (t.image.length < (circle ? MIN_CIRCLE_CLICKS : MIN_LINE_CLICKS)) {
      return bad(`Click at least ${circle ? MIN_CIRCLE_CLICKS : MIN_LINE_CLICKS} points along each ${circle ? "curve" : "line"}`);
    }
  }
  const ids = [...points.map((p) => p.landmark), ...traces.map((t) => t.feature)];
  const canMeasure = soccer && !size ? reachable(ids) : { length: false, width: false };
  const fixed = size ?? DEFAULT_PITCH;
  const extra = (canMeasure.length ? 1 : 0) + (canMeasure.width ? 1 : 0);
  if (constraintCount(points, traces, fieldSpec(fieldId, fixed)) < 8 + extra) {
    return bad("Not enough to place the field: add a mark, another line, or more clicks along a curve");
  }

  const run = (free: { length: boolean; width: boolean }, at: PitchSize) => {
    const pr: Problem = { field: fieldId, points, traces, free, fixed: at };
    let best: { p: number[]; cost: number } | null = null;
    const starts = guesses(pr)
      .map((p) => ({ p, cost: sumSq(residuals(p, pr)) }))
      .filter((s) => Number.isFinite(s.cost))
      .sort((a, b) => a.cost - b.cost)
      .slice(0, 12);
    for (const s of starts) {
      const r = refine(s.p, pr);
      const { H } = unpack(r.p, pr);
      if (!sameOrientation(H, allClicks(points, traces))) continue;
      if (!best || r.cost < best.cost) best = r;
    }
    return best ? { ...best, pr } : null;
  };

  let fit = run(canMeasure, fixed);
  if (!fit) return bad("These clicks do not fit a flat field: check each mark and line");

  // How well the fit holds each free side: two standard errors from the curvature of the fit.
  let pitch: PitchFit | null = null;
  if (soccer) {
    const plusMinus: { length: number | null; width: number | null } = { length: null, width: null };
    const grade: { length: PitchSideFit; width: PitchSideFit } = {
      length: size ? "given" : "default",
      width: size ? "given" : "default",
    };
    if (canMeasure.length || canMeasure.width) {
      const r = residuals(fit.p, fit.pr);
      const J = jacobian(fit.p, fit.pr, r);
      const { JtJ } = normalEquations(J, r);
      const dof = Math.max(1, r.length - fit.p.length);
      const sigma = Math.max(MIN_CLICK_ERROR_M, Math.sqrt(fit.cost / dof));
      const n = fit.p.length;
      const inv = (k: number) => {
        const e = new Array<number>(n).fill(0);
        e[k] = 1;
        const col = solveLinear(
          JtJ.map((row, i) => row.map((v, j) => (i === j ? v + 1e-12 : v))),
          e,
        );
        return col ? col[k]! : Infinity;
      };
      let k = 8;
      const refit: { length: boolean; width: boolean } = { ...canMeasure };
      for (const side of ["length", "width"] as const) {
        if (!canMeasure[side]) continue;
        const v = inv(k++);
        const pm = v > 0 && Number.isFinite(v) ? 2 * sigma * Math.sqrt(v) : Infinity;
        grade[side] = pm <= MAX_PITCH_ERROR_M ? "measured" : pm <= MAX_PITCH_FIT_M ? "loose" : "default";
        plusMinus[side] = grade[side] === "default" ? null : pm;
        if (grade[side] === "default") refit[side] = false;
      }
      if (refit.length !== canMeasure.length || refit.width !== canMeasure.width) {
        const again = run(refit, fixed);
        if (again) fit = again;
      }
    }
    const { size: used } = unpack(fit.p, fit.pr);
    pitch = { size: used, measured: grade, plusMinusM: plusMinus, rmsM: null };
  }

  const r = residuals(fit.p, fit.pr).slice(0, points.length * 2 + traces.reduce((s, t) => s + t.image.length, 0));
  const misses: number[] = [];
  for (let i = 0; i < points.length; i++) misses.push(Math.hypot(r[2 * i]!, r[2 * i + 1]!));
  for (let i = points.length * 2; i < r.length; i++) misses.push(Math.abs(r[i]!));
  const rms = Math.sqrt(misses.reduce((s, x) => s + x * x, 0) / Math.max(1, misses.length));
  const maxErr = Math.max(...misses);
  if (pitch) pitch.rmsM = rms;
  const { H } = unpack(fit.p, fit.pr);
  if (maxErr > MAX_FIT_ERROR_M) {
    return { homography: null, pitch, rmsM: rms, maxErrorM: maxErr, problem: `The marks and lines disagree by up to ${maxErr.toFixed(1)} m: check each one` };
  }
  return { homography: H, pitch, rmsM: rms, maxErrorM: maxErr, problem: null };
}

export function traceFeature(field: FieldSpec, id: FeatureId): Feature | undefined {
  return features(field).find((f) => f.id === id);
}

/** For tests and checks: where a field point shows up in the frame under a frame-to-field homography. */
export function toImage(H: Mat3, at: Vec2): Vec2 | null {
  const [a, b, c, d, e, f, g, h, i] = H;
  // Inverse of H (adjugate; the scale does not matter for a homography).
  const inv: Mat3 = [e * i - f * h, c * h - b * i, b * f - c * e, f * g - d * i, a * i - c * g, c * d - a * f, d * h - e * g, b * g - a * h, a * e - b * d];
  return mapPoint(inv, at);
}

export type { PitchSize };
