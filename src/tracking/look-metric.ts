/**
 * Learning how to compare looks from the coach's names.
 *
 * The worker's look (`TrackEnds.look`, 16 numbers; tracker README "Appearance") was fitted on one practice
 * with "the same track over time" as its only notion of the same person. The coach's names say more: the
 * same player across shots, under other light and drone heights. From the named tracks of a film this
 * fits a Mahalanobis metric (the within-player spread of the looks, shrunk towards a sphere so a few names
 * cannot overfit it) and the same/different distance model `links.ts` turns distances into evidence with.
 *
 * It is used only when it beats the worker's own comparison on the coach's names, judged shot by shot:
 * each shot's named tracks are matched against player looks taken from the other shots, with the metric
 * fitted without that shot. Nothing here names anyone; it only changes how likely the suggestions are.
 */
import type { TrackEnds, TrackLabel } from "./labels";
import { DEFAULT_LINKS, lookDistance, medianLook, type LinkParams } from "./links";

export interface LookMetricParams {
  /** Share of the within-player spread replaced by its average, so a few names cannot overfit it. */
  shrink: number;
  /** Fewer named players with looks in two or more shots than this, and nothing is learned. */
  minPlayers: number;
  /** Fewer held-out matches than this, and nothing is learned. */
  minQueries: number;
  /** The learned metric must get this many more held-out matches right (share) to be used. */
  minGain: number;
  /**
   * Also stretch the directions players differ in (LDA on the whitened looks), each by the square root of its
   * between-player spread over the average, shrunk this much toward no stretch; null leaves it out (the app's).
   * Tried 2026-12-06 and in the fair retest (IMPOSSIBLE.md).
   */
  lda?: number | null;
}

export const DEFAULT_LOOK_METRIC: LookMetricParams = { shrink: 0.5, minPlayers: 4, minQueries: 20, minGain: 0.03 };

/** One named track with a look: who it is, which shot it is in. */
export interface LookSample {
  playerId: string;
  shot: number;
  look: number[];
}

export interface LookMetric {
  /** Applied to a look before comparing (row-major, dims x dims). */
  transform: number[][];
  lookSame: LinkParams["lookSame"];
  lookDiff: LinkParams["lookDiff"];
}

export interface LookEval {
  /** Held-out named tracks whose player was ranked first. */
  hits: number;
  queries: number;
  /** Mean rank of the right player (1 is first). */
  meanRank: number | null;
}

export interface LearnedLooks {
  tracks: TrackEnds[];
  params: LinkParams;
  /** What the worker's comparison and the learned one scored on the coach's names (null: not enough). */
  baseline: LookEval | null;
  learned: LookEval | null;
  used: boolean;
}

/** The shot (index into the cuts) a file time is in. */
export function shotAt(sceneCuts: readonly number[], t: number): number {
  let k = 0;
  for (const c of sceneCuts) if (c <= t) k++;
  return k;
}

/** The named tracks with a look, the name covering at least `minCover` of the track. */
export function lookSamples(
  tracks: readonly TrackEnds[],
  labels: readonly TrackLabel[],
  sceneCuts: readonly number[],
  minCover = DEFAULT_LINKS.lookMinCover,
): LookSample[] {
  const byId = new Map(tracks.map((t) => [t.trackId, t]));
  const out: LookSample[] = [];
  for (const l of labels) {
    const t = byId.get(l.trackId);
    if (!t?.look) continue;
    const span = t.lastT - t.firstT;
    const cover = Math.min(l.endT, t.lastT) - Math.max(l.startT, t.firstT);
    if (span > 0 && cover < minCover * span) continue;
    out.push({ playerId: l.playerId, shot: shotAt(sceneCuts, (t.firstT + t.lastT) / 2), look: t.look });
  }
  return out;
}

const apply = (m: number[][] | null, x: number[]): number[] =>
  m ? m.map((row) => row.reduce((s, v, j) => s + v * x[j]!, 0)) : x;

/**
 * Each held-out sample's player ranked by distance to the players' looks from the other shots. `fitFor`
 * gives the transform to use for a held-out shot (fitted without it), or null for the raw looks.
 */
export function evaluateLooks(samples: readonly LookSample[], fitFor: (shot: number) => number[][] | null): LookEval {
  let hits = 0;
  let queries = 0;
  let rankSum = 0;
  const shots = [...new Set(samples.map((s) => s.shot))];
  for (const shot of shots) {
    const m = fitFor(shot);
    const others = new Map<string, number[][]>();
    for (const s of samples) if (s.shot !== shot) others.set(s.playerId, [...(others.get(s.playerId) ?? []), apply(m, s.look)]);
    const players = [...others].map(([id, looks]) => [id, medianLook(looks)!] as const);
    if (players.length < 2) continue;
    for (const s of samples) {
      if (s.shot !== shot || !others.has(s.playerId)) continue;
      const x = apply(m, s.look);
      const d = new Map(players.map(([id, look]) => [id, lookDistance(x, look)!]));
      const own = d.get(s.playerId)!;
      const rank = 1 + [...d.values()].filter((v) => v < own).length;
      queries++;
      rankSum += rank;
      if (rank === 1) hits++;
    }
  }
  return { hits, queries, meanRank: queries ? rankSum / queries : null };
}

/** Eigen-decomposition of a symmetric matrix (cyclic Jacobi): values and unit column vectors. */
export function symmetricEigen(a: readonly number[][]): { values: number[]; vectors: number[][] } {
  const n = a.length;
  const m = a.map((r) => [...r]);
  const v: number[][] = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) off += m[i]![j]! ** 2;
    if (off < 1e-20) break;
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        const apq = m[p]![q]!;
        if (Math.abs(apq) < 1e-300) continue;
        const theta = (m[q]![q]! - m[p]![p]!) / (2 * apq);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < n; k++) {
          const mkp = m[k]![p]!;
          const mkq = m[k]![q]!;
          m[k]![p] = c * mkp - s * mkq;
          m[k]![q] = s * mkp + c * mkq;
        }
        for (let k = 0; k < n; k++) {
          const mpk = m[p]![k]!;
          const mqk = m[q]![k]!;
          m[p]![k] = c * mpk - s * mqk;
          m[q]![k] = s * mpk + c * mqk;
        }
        for (let k = 0; k < n; k++) {
          const vkp = v[k]![p]!;
          const vkq = v[k]![q]!;
          v[k]![p] = c * vkp - s * vkq;
          v[k]![q] = s * vkp + c * vkq;
        }
      }
    }
  }
  return { values: m.map((r, i) => r[i]!), vectors: v };
}

/** The inverse square root of the shrunk within-player spread of the samples, or null if too few. */
export function fitTransform(samples: readonly LookSample[], params: LookMetricParams = DEFAULT_LOOK_METRIC): number[][] | null {
  const byPlayer = new Map<string, number[][]>();
  for (const s of samples) byPlayer.set(s.playerId, [...(byPlayer.get(s.playerId) ?? []), s.look]);
  const groups = [...byPlayer.values()].filter((g) => g.length >= 2);
  if (groups.length < params.minPlayers) return null;
  const d = groups[0]![0]!.length;
  const cov = Array.from({ length: d }, () => new Array<number>(d).fill(0));
  let n = 0;
  for (const g of groups) {
    const mean = Array.from({ length: d }, (_, j) => g.reduce((s, x) => s + x[j]!, 0) / g.length);
    for (const x of g) {
      for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) cov[i]![j]! += (x[i]! - mean[i]!) * (x[j]! - mean[j]!);
    }
    n += g.length - 1;
  }
  const trace = cov.reduce((s, r, i) => s + r[i]!, 0) / n / d;
  const shrunk = cov.map((r, i) => r.map((v, j) => (1 - params.shrink) * (v / n) + (i === j ? params.shrink * trace : 0)));
  const { values, vectors } = symmetricEigen(shrunk);
  const floor = trace * 1e-6;
  // V diag(1/sqrt(lambda)) V^T
  const w = Array.from({ length: d }, (_, i) =>
    Array.from({ length: d }, (_, j) => values.reduce((s, lam, k) => s + (vectors[i]![k]! * vectors[j]![k]!) / Math.sqrt(Math.max(lam, floor)), 0)),
  );
  if (params.lda === null || params.lda === undefined) return w;
  // Between-player spread of the players' mean looks once whitened, and a stretch along its directions.
  const means = groups.map((g) => apply(w, Array.from({ length: d }, (_, j) => g.reduce((s, x) => s + x[j]!, 0) / g.length)));
  const centre = Array.from({ length: d }, (_, j) => means.reduce((s, m) => s + m[j]!, 0) / means.length);
  const sb = Array.from({ length: d }, (_, i) => Array.from({ length: d }, (_, j) => means.reduce((s, m) => s + (m[i]! - centre[i]!) * (m[j]! - centre[j]!), 0) / means.length));
  const between = symmetricEigen(sb);
  const avg = between.values.reduce((s, v) => s + Math.max(v, 0), 0) / d || 1;
  const stretch = between.values.map((v) => params.lda! + (1 - params.lda!) * Math.sqrt(Math.max(v, 0) / avg));
  // U diag(stretch) U^T W
  const s = Array.from({ length: d }, (_, i) => Array.from({ length: d }, (_, j) => stretch.reduce((acc, k, n) => acc + between.vectors[i]![n]! * between.vectors[j]![n]! * k, 0)));
  return s.map((row) => Array.from({ length: d }, (_, j) => row.reduce((acc, v, k) => acc + v * w[k]![j]!, 0)));
}

/** Log-distance model for the same player and for two different players, from samples in different shots. */
export function fitDistances(samples: readonly LookSample[], m: number[][] | null): Pick<LookMetric, "lookSame" | "lookDiff"> | null {
  const same: number[] = [];
  const diff: number[] = [];
  const xs = samples.map((s) => ({ ...s, x: apply(m, s.look) }));
  for (let i = 0; i < xs.length; i++) {
    for (let j = i + 1; j < xs.length; j++) {
      if (xs[i]!.shot === xs[j]!.shot) continue;
      const d = Math.log(Math.max(lookDistance(xs[i]!.x, xs[j]!.x)!, 1e-3));
      (xs[i]!.playerId === xs[j]!.playerId ? same : diff).push(d);
    }
  }
  if (same.length < 10 || diff.length < 10) return null;
  const stats = (v: number[]) => {
    const mean = v.reduce((s, x) => s + x, 0) / v.length;
    const sd = Math.sqrt(v.reduce((s, x) => s + (x - mean) ** 2, 0) / (v.length - 1));
    return { mean, sd: Math.max(sd, 0.05) };
  };
  return { lookSame: stats(same), lookDiff: stats(diff) };
}

const transformTrack = (t: TrackEnds, m: number[][]): TrackEnds => ({
  ...t,
  look: t.look ? apply(m, t.look) : t.look,
  firstLook: t.firstLook ? apply(m, t.firstLook) : t.firstLook,
  lastLook: t.lastLook ? apply(m, t.lastLook) : t.lastLook,
});

/**
 * The tracks and link parameters to suggest names with: the coach's names teach a new way to compare
 * looks when that beats the worker's own on held-out shots, otherwise everything is returned unchanged.
 */
export function learnLooks(
  tracks: TrackEnds[],
  labels: readonly TrackLabel[],
  sceneCuts: readonly number[],
  params: LinkParams = DEFAULT_LINKS,
  metric: LookMetricParams = DEFAULT_LOOK_METRIC,
): LearnedLooks {
  const unchanged = (baseline: LookEval | null, learned: LookEval | null): LearnedLooks => ({ tracks, params, baseline, learned, used: false });
  const samples = lookSamples(tracks, labels, sceneCuts, params.lookMinCover);
  const shotsOf = new Map<string, Set<number>>();
  for (const s of samples) shotsOf.set(s.playerId, (shotsOf.get(s.playerId) ?? new Set()).add(s.shot));
  if ([...shotsOf.values()].filter((s) => s.size >= 2).length < metric.minPlayers) return unchanged(null, null);
  const baseline = evaluateLooks(samples, () => null);
  if (baseline.queries < metric.minQueries) return unchanged(baseline, null);
  const learned = evaluateLooks(samples, (shot) => fitTransform(samples.filter((s) => s.shot !== shot), metric));
  if (learned.queries < metric.minQueries || learned.hits / learned.queries < baseline.hits / baseline.queries + metric.minGain) {
    return unchanged(baseline, learned);
  }
  const m = fitTransform(samples, metric);
  const dist = m && fitDistances(samples, m);
  if (!m || !dist) return unchanged(baseline, learned);
  // "This end looks like someone else" keeps its place between the same and different distances.
  const at = (Math.log(params.endLookMaxDistance) - params.lookSame.mean) / (params.lookDiff.mean - params.lookSame.mean);
  const endLookMaxDistance = Math.exp(dist.lookSame.mean + at * (dist.lookDiff.mean - dist.lookSame.mean));
  return {
    tracks: tracks.map((t) => transformTrack(t, m)),
    params: { ...params, ...dist, endLookMaxDistance },
    baseline,
    learned,
    used: true,
  };
}
