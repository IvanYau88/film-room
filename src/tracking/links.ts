/**
 * Re-linking: when a named player's track breaks, who is the new track?
 *
 * Every (named player that went missing, new unnamed track) pair is scored with a log-likelihood, and
 * compared against an explicit "someone else" explanation (a bench player, a spectator, an unnamed
 * player). Tracks that start around the same time compete for the same players, so the posterior is
 * computed jointly: a player continues at most one track at a time.
 *
 * - Motion: where the player should be when the new track starts, from the last 0.5 s of their motion,
 *   damped. The miss, in box heights, is heavy-tailed (2D Student-t, 3 degrees of freedom) with a scale
 *   that grows with the gap and depends on how fast the player was moving.
 * - Size: the log ratio of box heights, Gaussian, with a spread that grows with the gap.
 * - Frame edge: a player who left through an edge and a track that appears on the same edge is a likely
 *   re-entry, however long the gap and wherever the motion model thinks they went.
 * - Someone else: a uniform position over the frame (a bit more weight on the edges, where people walk in).
 *
 * Suggestions are for the coach to confirm with a click, never applied on their own. The defaults were
 * fitted on unbroken tracks of the 45 s drone test clip; `LinkParams` holds every number.
 */
import { labelAt, type Box, type Suggestion, type SuggestionOption, type TrackEnds, type TrackLabel } from "./labels";

/** Motion spread for players moving at a speed up to `maxSpeed` (box heights per second). */
export interface SpeedBin {
  maxSpeed: number;
  /** Miss scale (box heights) at no gap: box jitter and the noise of a real break. */
  s0: number;
  /** Extra scale per second of gap (box heights): how fast a player's position becomes uncertain. */
  s1: number;
}

export interface LinkParams {
  /** A new track may continue one that ended at most this long before it starts. */
  maxGapSec: number;
  /** Time constant of the velocity damping: displacement is v * tau * (1 - exp(-gap / tau)). */
  tau: number;
  /** Slowest first. The last bin is also used for tracks imported without a velocity. */
  speedBins: SpeedBin[];
  /** Size spread (log ratio of box heights): sqrt(a0^2 + (a1 * gap)^2). */
  sizeSd0: number;
  sizeSd1: number;
  /** Density of the log size of a track that is someone else (per unit of log height). */
  elseSizeDensity: number;
  /** Prior weight of "someone else" against each named player (which each weigh 1). */
  elsePrior: number;
  /** Share of "someone else" arrivals that appear on a frame edge, when the new track starts on one. */
  elseEdgeShare: number;
  /** A box within this fraction of the frame edge counts as touching it. */
  edgeMargin: number;
  /** Weight of "left by this edge and came back by it" against the motion model, when both hold. */
  edgeWeight: number;
  /** Along-edge return position spread (box heights): sqrt(e0^2 + (e1 * gap)^2). */
  edgeSd0: number;
  edgeSd1: number;
  /** The top name is shown on its own at this posterior or more. */
  nameThreshold: number;
  /** Below it, the top two names are offered as a choice when together they reach this... */
  choiceThreshold: number;
  /** ...and the second has at least this much. */
  minRunnerUp: number;
  /** Options this far (in log) below their track's best are dropped before the joint is enumerated. */
  prune: number;
}

export const DEFAULT_LINKS: LinkParams = {
  maxGapSec: 8,
  tau: 0.5,
  speedBins: [
    { maxSpeed: 0.3, s0: 0.15, s1: 0.1 },
    { maxSpeed: 1, s0: 0.25, s1: 0.3 },
    { maxSpeed: Infinity, s0: 0.3, s1: 0.5 },
  ],
  sizeSd0: 0.12,
  sizeSd1: 0.04,
  elseSizeDensity: 0.3,
  elsePrior: 0.1,
  elseEdgeShare: 0.3,
  edgeMargin: 0.005,
  edgeWeight: 0.7,
  edgeSd0: 2,
  edgeSd1: 0.4,
  nameThreshold: 0.9,
  choiceThreshold: 0.9,
  minRunnerUp: 0.1,
  prune: 12,
};

/** Frame edges a box can touch. */
export type Edge = "left" | "right" | "top" | "bottom";

/** Which frame edge a box touches (the nearest, in a corner), if any. */
export function edgeOf(box: Box, margin: number): Edge | null {
  const [x, y, w, h] = box;
  const gaps: Array<[Edge, number]> = [
    ["left", x],
    ["right", 1 - (x + w)],
    ["top", y],
    ["bottom", 1 - (y + h)],
  ];
  let best: [Edge, number] | null = null;
  for (const g of gaps) if (g[1] <= margin && (!best || g[1] < best[1])) best = g;
  return best ? best[0] : null;
}

/**
 * Velocity of a track's box centre over its last `windowSec`, in normalized frame units per second
 * (least squares over the samples; null when there are too few to tell). Samples are [t, x, y], oldest first.
 */
export function trailingVelocity(
  samples: ReadonlyArray<readonly [number, number, number]>,
  windowSec = 0.5,
): [number, number] | null {
  const last = samples[samples.length - 1];
  if (!last) return null;
  const end = last[0];
  const recent = samples.filter((s) => s[0] >= end - windowSec - 1e-9);
  if (recent.length < 3) return null;
  const n = recent.length;
  const mt = recent.reduce((a, s) => a + s[0], 0) / n;
  const mx = recent.reduce((a, s) => a + s[1], 0) / n;
  const my = recent.reduce((a, s) => a + s[2], 0) / n;
  let stt = 0;
  let stx = 0;
  let sty = 0;
  for (const [t, x, y] of recent) {
    stt += (t - mt) ** 2;
    stx += (t - mt) * (x - mx);
    sty += (t - mt) * (y - my);
  }
  if (stt < 1e-6) return null;
  return [stx / stt, sty / stt];
}

const LOG_2PI = Math.log(2 * Math.PI);

/** log density of a 2D Student-t with 3 degrees of freedom and scale s, at distance r (same units as s). */
const logT2 = (r: number, s: number) => -LOG_2PI - 2 * Math.log(s) - 2.5 * Math.log1p((r * r) / (3 * s * s));

/** log density of a 1D Student-t with 3 degrees of freedom and scale s, at offset a. */
const logT1 = (a: number, s: number) => Math.log(0.3676) - Math.log(s) - 2 * Math.log1p((a * a) / (3 * s * s));

const logNormal = (d: number, sd: number) => -0.5 * LOG_2PI - Math.log(sd) - (d * d) / (2 * sd * sd);

/** A box centre in frame-height units, so that x and y distances are in the same unit. */
const centre = (b: Box, aspect: number) => [(b[0] + b[2] / 2) * aspect, b[1] + b[3] / 2] as const;

/** Position of a box centre along an edge, in frame-height units. */
const alongEdge = (b: Box, edge: Edge, aspect: number) => {
  const [cx, cy] = centre(b, aspect);
  return edge === "left" || edge === "right" ? cy : cx;
};

/**
 * Log density, per unit of frame area (frame height = 1), of the new track B starting where and as big as
 * it does, if it is the player whose track A ended `gap` seconds earlier.
 */
export function linkLogLikelihood(a: TrackEnds, b: TrackEnds, aspect: number, params: LinkParams = DEFAULT_LINKS): number {
  const gap = b.firstT - a.lastT;
  const hA = Math.max(a.lastBox[3], 1e-6);
  const hB = Math.max(b.firstBox[3], 1e-6);

  const [ax, ay] = centre(a.lastBox, aspect);
  const [bx, by] = centre(b.firstBox, aspect);
  const vel = a.lastVel ?? null;
  const [vx, vy] = vel ? [vel[0] * aspect, vel[1]] : [0, 0];
  const speed = Math.hypot(vx, vy) / hA;
  // Without a velocity the widest spread applies.
  const widest = params.speedBins[params.speedBins.length - 1]!;
  const bin = vel ? (params.speedBins.find((s) => speed <= s.maxSpeed) ?? widest) : widest;
  const reach = params.tau * (1 - Math.exp(-gap / params.tau));
  const miss = Math.hypot(bx - (ax + vx * reach), by - (ay + vy * reach)) / hA;
  const scale = Math.hypot(bin.s0, bin.s1 * gap);
  // Per unit of area: the scale is in box heights of A.
  let position = logT2(miss, scale) - 2 * Math.log(hA);

  const exit = edgeOf(a.lastBox, params.edgeMargin);
  if (exit && exit === edgeOf(b.firstBox, params.edgeMargin)) {
    const offset = Math.abs(alongEdge(b.firstBox, exit, aspect) - alongEdge(a.lastBox, exit, aspect)) / hA;
    const edgeLog = logT1(offset, Math.hypot(params.edgeSd0, params.edgeSd1 * gap)) - 2 * Math.log(hA);
    position = logSumExp(Math.log(params.edgeWeight) + edgeLog, Math.log(1 - params.edgeWeight) + position);
  }

  const size = logNormal(Math.log(hB / hA), Math.hypot(params.sizeSd0, params.sizeSd1 * gap));
  return position + size;
}

/** Log density, per unit of frame area, of the new track B being someone nobody named. */
export function elseLogLikelihood(b: TrackEnds, aspect: number, params: LinkParams = DEFAULT_LINKS): number {
  let density = 1 / aspect;
  if (edgeOf(b.firstBox, params.edgeMargin)) {
    const band = 2 * (aspect + 1) * Math.max(b.firstBox[3], 1e-6);
    density = (1 - params.elseEdgeShare) * density + params.elseEdgeShare / band;
  }
  return Math.log(density) + Math.log(params.elseSizeDensity);
}

function logSumExp(...xs: number[]): number {
  const m = Math.max(...xs);
  if (m === -Infinity) return -Infinity;
  return m + Math.log(xs.reduce((s, x) => s + Math.exp(x - m), 0));
}

/** One way a new track might continue: a named player's track that ended earlier. */
interface Option {
  playerId: string;
  /** The labelled track that ended just before. */
  fromTrackId: number;
  logWeight: number;
}

interface Query {
  track: TrackEnds;
  /** Best first. */
  options: Option[];
  elseLogWeight: number;
}

/**
 * Enumerations larger than this many search steps are not attempted: the cluster falls back to each track's
 * own posterior (`trackPosterior`).
 */
const SEARCH_BUDGET = 200_000;

/** Tracks that are on screen at the same time, so cannot both be the same player. */
const overlap = (a: TrackEnds, b: TrackEnds) => a.firstT <= b.lastT && b.firstT <= a.lastT;

/**
 * Posterior of each option of each query in one cluster of queries that compete for the same players
 * (index `options.length` is "someone else"), or null when the cluster is too big to enumerate.
 */
function clusterPosterior(queries: Query[]): number[][] | null {
  // Per query: each named player it might be, then "someone else" (player null).
  const choices = queries.map((q) => [
    ...q.options.map((o) => ({ player: o.playerId as string | null, logWeight: o.logWeight })),
    { player: null, logWeight: q.elseLogWeight },
  ]);
  const totals = choices.map((c) => c.map(() => -Infinity));
  // Players are exclusive only among tracks that overlap in time.
  const assigned = new Map<string, TrackEnds[]>();
  const picked: number[] = [];
  let grand = -Infinity;
  let steps = 0;
  let overBudget = false;

  const free = (player: string, t: TrackEnds) => !(assigned.get(player) ?? []).some((o) => overlap(o, t));

  const walk = (i: number, logW: number) => {
    if (overBudget) return;
    if (++steps > SEARCH_BUDGET) {
      overBudget = true;
      return;
    }
    const q = queries[i];
    if (!q) {
      grand = logSumExp(grand, logW);
      picked.forEach((c, k) => {
        const row = totals[k]!;
        row[c] = logSumExp(row[c]!, logW);
      });
      return;
    }
    choices[i]!.forEach(({ player, logWeight }, c) => {
      if (player && !free(player, q.track)) return;
      picked[i] = c;
      if (player) assigned.set(player, [...(assigned.get(player) ?? []), q.track]);
      walk(i + 1, logW + logWeight);
      if (player) assigned.get(player)!.pop();
    });
  };
  walk(0, 0);
  if (overBudget) return null;
  return totals.map((row) => row.map((x) => Math.exp(x - grand)));
}

/** Posterior of each option of one query on its own, over all its options and "someone else". */
function trackPosterior(q: Query): number[] {
  const logWeights = [...q.options.map((o) => o.logWeight), q.elseLogWeight];
  const total = logSumExp(...logWeights);
  return logWeights.map((w) => Math.exp(w - total));
}

/**
 * When a labelled track breaks, the tracker starts a new, unlabelled track for the same player nearby.
 * For each unlabelled track, work out how likely each named player that went missing shortly before it is
 * to be it (against "someone else"), and suggest the name when that is near certain, or the top two names
 * when it is one of two. Players already placed elsewhere at the time are not candidates. Suggestions are
 * for the coach to confirm, never applied on their own.
 *
 * `aspect` is the frame's width over its height: boxes are normalized, so distances need it.
 */
export function suggestLabels(
  tracks: TrackEnds[],
  labels: TrackLabel[],
  sceneCuts: number[],
  aspect: number,
  params: LinkParams = DEFAULT_LINKS,
): Map<number, Suggestion> {
  // Each named player's most recent track, by when that track ended.
  const byId = new Map(tracks.map((t) => [t.trackId, t]));
  const playersTracks = new Map<string, TrackEnds[]>();
  for (const l of labels) {
    const t = byId.get(l.trackId);
    if (!t || !(l.startT <= t.lastT && t.lastT <= l.endT)) continue;
    const list = playersTracks.get(l.playerId) ?? [];
    list.push(t);
    playersTracks.set(l.playerId, list);
  }
  for (const list of playersTracks.values()) list.sort((x, y) => x.lastT - y.lastT);

  const queries: Query[] = [];
  for (const b of tracks) {
    if (labelAt(labels, b.trackId, b.firstT)) continue;
    const options: Option[] = [];
    for (const [playerId, ended] of playersTracks) {
      let a: TrackEnds | undefined;
      for (const t of ended) if (t.trackId !== b.trackId && t.lastT < b.firstT) a = t;
      if (!a) continue;
      const gap = b.firstT - a.lastT;
      if (gap > params.maxGapSec) continue;
      if (sceneCuts.some((c) => a.lastT < c && c <= b.firstT)) continue;
      // Placed elsewhere while this track is on screen.
      const busy = labels.some(
        (l) => l.playerId === playerId && l.trackId !== a.trackId && l.startT <= b.lastT && b.firstT <= l.endT,
      );
      if (busy) continue;
      options.push({ playerId, fromTrackId: a.trackId, logWeight: linkLogLikelihood(a, b, aspect, params) });
    }
    if (options.length === 0) continue;
    const elseLogWeight = Math.log(params.elsePrior) + elseLogLikelihood(b, aspect, params);
    const best = Math.max(elseLogWeight, ...options.map((o) => o.logWeight));
    const kept = options.filter((o) => o.logWeight >= best - params.prune).sort((x, y) => y.logWeight - x.logWeight);
    if (kept.length === 0) continue;
    queries.push({ track: b, options: kept, elseLogWeight });
  }

  const out = new Map<number, Suggestion>();
  for (const cluster of clusters(queries)) {
    const joint = clusterPosterior(cluster);
    if (joint) {
      cluster.forEach((q, i) => {
        const suggestion = suggestionFrom(q, joint[i] ?? [], params);
        if (suggestion) out.set(q.track.trackId, suggestion);
      });
      continue;
    }
    // Too many to weigh together: each track on its own, never naming one player for two tracks at once.
    const alone = cluster.map((q) => suggestionFrom(q, trackPosterior(q), params));
    cluster.forEach((q, i) => {
      const suggestion = alone[i];
      if (!suggestion) return;
      const contested = cluster.some(
        (other, j) =>
          j !== i && overlap(q.track, other.track) && namesOf(alone[j]).some((p) => namesOf(suggestion).includes(p)),
      );
      if (!contested) out.set(q.track.trackId, suggestion);
    });
  }
  return out;
}

const namesOf = (s: Suggestion | null | undefined): string[] =>
  s ? [s.playerId, ...(s.alternative ? [s.alternative.playerId] : [])] : [];

/** Queries that could take the same player at the same time, grouped. */
function clusters(queries: Query[]): Query[][] {
  const parent = queries.map((_, i) => i);
  const find = (i: number): number => {
    const p = parent[i]!;
    if (p === i) return i;
    return (parent[i] = find(p));
  };
  const byPlayer = new Map<string, number[]>();
  queries.forEach((q, i) => {
    for (const o of q.options) {
      const others = byPlayer.get(o.playerId) ?? [];
      for (const j of others) if (overlap(q.track, queries[j]!.track)) parent[find(i)] = find(j);
      others.push(i);
      byPlayer.set(o.playerId, others);
    }
  });
  const groups = new Map<number, Query[]>();
  queries.forEach((q, i) => {
    const root = find(i);
    groups.set(root, [...(groups.get(root) ?? []), q]);
  });
  return [...groups.values()];
}

function suggestionFrom(q: Query, posterior: number[], params: LinkParams): Suggestion | null {
  const ranked = q.options
    .map((o, i) => ({ o, p: posterior[i] ?? 0 }))
    .sort((x, y) => y.p - x.p)
    .map(({ o, p }): SuggestionOption => ({ playerId: o.playerId, fromTrackId: o.fromTrackId, confidence: p }));
  const [first, second] = ranked;
  if (!first) return null;
  if (first.confidence >= params.nameThreshold) return first;
  if (second && second.confidence >= params.minRunnerUp && first.confidence + second.confidence >= params.choiceThreshold) {
    return { ...first, alternative: second };
  }
  return null;
}
