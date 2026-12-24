/**
 * Re-linking: when a named player's track breaks, who is the new track?
 *
 * Every (named player that went missing, new unnamed track) pair is scored with a log-likelihood, and
 * compared against an explicit "someone else" explanation (a bench player, a spectator, an unnamed
 * player). Tracks that are on screen at the same time compete for the same players, so the posterior is
 * computed jointly: a player continues at most one track at a time.
 *
 * - Motion: where the player should be when the new track starts, from the last 0.5 s of their motion,
 *   damped. The miss, in box heights, is heavy-tailed (2D Student-t, 3 degrees of freedom) with a scale
 *   that grows with the gap and depends on how fast the player was moving.
 * - Size: the log ratio of box heights, Gaussian, with a spread that grows with the gap.
 * - Frame edge: a player who left through an edge and a track that appears on the same edge is a likely
 *   re-entry, however long the gap and wherever the motion model thinks they went.
 * - Someone else: a uniform position over the frame (a bit more weight on the edges, where people walk in),
 *   or the continuation of an unnamed track that ended shortly before (motion and look as for a named
 *   player): when players pile up, the named player's track is not the only one that breaks there.
 * - Looks: when the worker read how players look (`TrackEnds.look`), the distance from the new track's look
 *   to the named player's (the median of their named tracks) is evidence for or against them, as a
 *   likelihood ratio of "same player" against "two different people". With it, a named player is also a
 *   candidate for a track that starts long after they went missing or in another shot, where motion says
 *   nothing: their position there is as uniform as anyone's, so only the look and a small prior count.
 *   The same holds when the named track's last seconds look like someone else (the tracker swapped two
 *   players inside it): where that track went is where the other player went.
 *
 * Suggestions are for the coach to confirm with a click, never applied on their own. The motion defaults
 * were fitted on unbroken tracks of the 45 s drone test clip, the look defaults on the 10-26 practice;
 * `LinkParams` holds every number.
 */
import type { AppearanceLinks } from "./schema";
import { apply, invert, mul, type Mat3 } from "./field";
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
  /**
   * At most this many named players seen long ago (or in another shot) are weighed for one track, the
   * likeliest-looking, so the joint stays small.
   */
  maxFarOptions: number;
  /** ...and only those at least this likely against "someone else" (a ratio): fainter ones never name anyone. */
  farMinRatio: number;
  /**
   * Log distance between two looks: Normal with this mean and spread for the same player, and for two
   * different people.
   */
  lookSame: { mean: number; sd: number };
  lookDiff: { mean: number; sd: number };
  /** A look moves the log weight by at most this much either way. */
  lookMaxLogRatio: number;
  /**
   * Prior weight of a named player for a track that starts after a scene cut or more than maxGapSec after
   * they went missing (against elsePrior for "someone else").
   */
  farPrior: number;
  /** A named track counts towards a player's look when the name covers at least this share of it. */
  lookMinCover: number;
  /**
   * A named track whose last few seconds look farther than this from the player is taken to end on
   * someone else (an identity swap inside the track): its motion says nothing about where the player went.
   */
  endLookMaxDistance: number;
  /**
   * Prior weight (against each named player's 1) that a new track continues an unnamed track that ended
   * shortly before: in a stack, an unnamed player's track breaks on the same spot as the named one's.
   */
  unnamedPrior: number;
  /**
   * A named player last named within this many seconds before a track starts (in any shot) is likely still on
   * the field: when motion cannot link them (another shot, or long gone from the frame), they weigh
   * recentPrior instead of farPrior.
   */
  recentSec: number;
  recentPrior: number;
  /**
   * How often a player's track carries their usual team (the tracker's shirt-colour guess, A or B); against
   * 0.5 for anyone else. A track whose team differs from the player's is evidence against them. 0.5 is off.
   */
  teamAgree: number;
  /**
   * After a swap: a player whose name the coach ended part way through a track ("Swap here") is somewhere
   * nearby when a new track starts within swapSec of it, in the same shot. The track's box at that moment is
   * not known here, so position says nothing: the player weighs swapPrior, and the look decides. 0 is off.
   */
  swapSec: number;
  swapPrior: number;
  /**
   * A name that overlaps a new track by at most this long at its start does not make the player busy there:
   * a name ended a moment late (where the coach clicked) or a box the tracker kept a beat after a swap.
   */
  busySlackSec: number;
  /**
   * A player named elsewhere only this long after a new track starts is not busy for it: the suggestion is
   * for the track's start, and a long track often swaps to someone else later (then named "From here on").
   */
  busyWindowSec: number;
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
  maxFarOptions: 3,
  farMinRatio: 0.01,
  // 10-26 practice: a track's first half against its second (same player; 470 pairs) and tracks on
  // screen together (different people; 7,676 pairs). Tracker README, "Appearance".
  lookSame: { mean: 0.98, sd: 0.44 },
  lookDiff: { mean: 1.78, sd: 0.4 },
  lookMaxLogRatio: 6,
  farPrior: 0.01,
  lookMinCover: 0.5,
  // 10-26 practice, clean drill shot: flags 6% of genuine track ends, catches 87% of ends that are someone else.
  endLookMaxDistance: 5,
  unnamedPrior: 0.5,
  recentSec: 0,
  recentPrior: 0.01,
  teamAgree: 0.5,
  swapSec: 2,
  // 11-11 and 11-9 naming replays: the coach's own pick list held the player within three for 234 of 362
  // tracks named by hand with these, 222 without.
  swapPrior: 0.5,
  busySlackSec: 0.5,
  // A player named anywhere along a track is busy for all of it: suggestions and "Find all" name whole tracks,
  // and a whole-track name that runs into the player's other name puts them in two places (a 3 s window here
  // let "Find all" offer such tracks, and accepting them failed).
  busyWindowSec: Infinity,
};

/**
 * Looks learned from the coach's names (`reid-cnn`, `tracker reid`) are unit vectors, so their distances are on
 * another scale than the colour vector's: these replace the look numbers of DEFAULT_LINKS for them. Fitted on
 * held-out shots of the 11-11 practice: a track's first half against its second (same player) and named tracks
 * on screen together (different players).
 */
export const REID_LOOKS: Pick<LinkParams, "lookSame" | "lookDiff" | "endLookMaxDistance"> = {
  // 241 track halves and 1,584 co-visible pairs, model trained on the earlier shots and 11-9.
  lookSame: { mean: -0.76, sd: 0.43 },
  lookDiff: { mean: -0.12, sd: 0.24 },
  endLookMaxDistance: 1,
};

/**
 * The same for looks from CLIP fine-tuned on the names (`reid-clip`, `tracker reid-train --backbone clip`), fitted
 * the same way on the 10-21 practice, which the model never trained on (tracker/scripts/reid-compare/fit_looks.py):
 * 115 track halves and 625 co-visible pairs, model a6cae25cee43 trained on the other seven named films. Same and
 * different players lie further apart than with a reid-cnn model on the same film (2.7 pooled sds against 2.3).
 */
export const REID_CLIP_LOOKS: Pick<LinkParams, "lookSame" | "lookDiff" | "endLookMaxDistance"> = {
  lookSame: { mean: -0.72, sd: 0.47 },
  lookDiff: { mean: 0.27, sd: 0.2 },
  endLookMaxDistance: 0.9,
};

/** Fewest pairs of each kind for a model's own link numbers to be trusted over the method's defaults. */
export const MIN_LINK_PAIRS = 30;

/**
 * The link numbers for a run, by the appearance method its tracks were read with (`pipeline.appearance`). A
 * trained model that carries its own numbers (`pipeline.appearance.links`, fitted on a film it never trained on)
 * uses them: a retrain spreads distances differently, and the defaults below were fitted on one model.
 */
export function linkParamsFor(appearanceMethod: string | null | undefined, links?: AppearanceLinks | null): LinkParams {
  const base =
    appearanceMethod === "reid-cnn"
      ? { ...DEFAULT_LINKS, ...REID_LOOKS }
      : appearanceMethod === "reid-clip"
        ? { ...DEFAULT_LINKS, ...REID_CLIP_LOOKS }
        : DEFAULT_LINKS;
  if (base === DEFAULT_LINKS || !links || links.same_pairs < MIN_LINK_PAIRS || links.diff_pairs < MIN_LINK_PAIRS) return base;
  return {
    ...base,
    lookSame: { mean: links.look_same.mean, sd: links.look_same.sd },
    lookDiff: { mean: links.look_diff.mean, sd: links.look_diff.sd },
    endLookMaxDistance: links.end_look_max_distance,
  };
}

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

  // With the drone's motion recorded, carry B's start into A's last frame through the motion between
  // them: during a pan the frame moves a player height or more a second under a standing player.
  const carried = steadyStart(a, b);
  const [ax, ay] = centre(a.lastBox, aspect);
  const [bx, by] = carried ? [carried[0] * aspect, carried[1]] : centre(b.firstBox, aspect);
  const vel = carried ? (a.lastVelSteady ?? null) : (a.lastVel ?? null);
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

/** B's first box centre in A's last frame (normalized), when both are in one shot with the motion known. */
export function steadyStart(a: TrackEnds, b: TrackEnds): [number, number] | null {
  if (!a.lastCam || !b.firstCam || a.lastShot === undefined || a.lastShot !== b.firstShot) return null;
  const fromB = invert(b.firstCam as Mat3);
  if (!fromB) return null;
  const H = mul(a.lastCam as Mat3, fromB);
  return apply(H, [b.firstBox[0] + b.firstBox[2] / 2, b.firstBox[1] + b.firstBox[3] / 2]);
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

/** Log likelihood ratio of "same player" against "two different people" for two looks this far apart. */
export function lookLogRatio(distance: number, params: LinkParams = DEFAULT_LINKS): number {
  const x = Math.log(Math.max(distance, 1e-3));
  const ratio = logNormal(x - params.lookSame.mean, params.lookSame.sd) - logNormal(x - params.lookDiff.mean, params.lookDiff.sd);
  return Math.max(-params.lookMaxLogRatio, Math.min(params.lookMaxLogRatio, ratio));
}

/** Euclidean distance between two looks (null when either is missing or they differ in length). */
export function lookDistance(a: number[] | null | undefined, b: number[] | null | undefined): number | null {
  if (!a || !b || a.length !== b.length) return null;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += (a[i]! - b[i]!) ** 2;
  return Math.sqrt(sum);
}

/** Per-number median of several looks: one track with someone else in it does not move it much. */
export function medianLook(looks: number[][]): number[] | null {
  const first = looks[0];
  if (!first) return null;
  return first.map((_, i) => {
    const xs = looks.map((l) => l[i]!).sort((x, y) => x - y);
    const mid = xs.length >> 1;
    return xs.length % 2 ? xs[mid]! : (xs[mid - 1]! + xs[mid]!) / 2;
  });
}

/** One way a new track might continue: a named player's track that ended earlier. */
export interface LinkOption {
  playerId: string;
  /** Seen long ago or in another shot: only the look links them. */
  far: boolean;
  /** The labelled track that ended just before, or the player's closest-looking named track when far. */
  fromTrackId: number;
  logWeight: number;
}

export interface Query {
  track: TrackEnds;
  /** Best first. */
  options: LinkOption[];
  elseLogWeight: number;
}

/** What the labels say about the named players, gathered once for all the tracks being asked about. */
export interface LinkContext {
  tracks: TrackEnds[];
  labels: TrackLabel[];
  sceneCuts: number[];
  aspect: number;
  params: LinkParams;
  /** Each named player's tracks, by when they ended. */
  playersTracks: Map<string, TrackEnds[]>;
  /** Each named player's look, from their named tracks that have one. */
  playerLooks: Map<string, number[]>;
  /** Player id -> tracks the coach said are not them. */
  rejected: Map<string, Set<number>>;
  /** Each named player's labels. */
  playerLabels: Map<string, TrackLabel[]>;
  byId: Map<number, TrackEnds>;
  /** Tracks with no name at their end, by when they ended. */
  unnamedEnds: TrackEnds[];
  /** Each named player's usual team (most of their named tracks), when the tracker read one. */
  playerTeams: Map<string, "A" | "B">;
}

export function linkContext(
  tracks: TrackEnds[],
  labels: TrackLabel[],
  sceneCuts: number[],
  aspect: number,
  params: LinkParams = DEFAULT_LINKS,
  rejected: Map<string, Set<number>> = new Map(),
): LinkContext {
  const byId = new Map(tracks.map((t) => [t.trackId, t]));
  const playersTracks = new Map<string, TrackEnds[]>();
  const looks = new Map<string, number[][]>();
  for (const l of labels) {
    const t = byId.get(l.trackId);
    if (!t) continue;
    if (l.startT <= t.lastT && t.lastT <= l.endT) {
      const list = playersTracks.get(l.playerId) ?? [];
      list.push(t);
      playersTracks.set(l.playerId, list);
    }
    const span = t.lastT - t.firstT;
    const cover = Math.min(l.endT, t.lastT) - Math.max(l.startT, t.firstT);
    if (t.look && (span <= 0 || cover >= params.lookMinCover * span)) {
      looks.set(l.playerId, [...(looks.get(l.playerId) ?? []), t.look]);
    }
  }
  for (const list of playersTracks.values()) list.sort((x, y) => x.lastT - y.lastT);
  const playerLooks = new Map<string, number[]>();
  for (const [playerId, list] of looks) {
    const look = medianLook(list);
    if (look) playerLooks.set(playerId, look);
  }
  const unnamedEnds = tracks.filter((t) => !labelAt(labels, t.trackId, t.lastT)).sort((x, y) => x.lastT - y.lastT);
  const playerLabels = new Map<string, TrackLabel[]>();
  for (const l of labels) playerLabels.set(l.playerId, [...(playerLabels.get(l.playerId) ?? []), l]);
  const playerTeams = new Map<string, "A" | "B">();
  for (const [playerId, ls] of playerLabels) {
    let a = 0;
    let b = 0;
    for (const l of ls) {
      const team = byId.get(l.trackId)?.team;
      if (team === "A") a++;
      else if (team === "B") b++;
    }
    if (a !== b) playerTeams.set(playerId, a > b ? "A" : "B");
  }
  return {
    tracks,
    labels,
    sceneCuts,
    aspect,
    params,
    playersTracks,
    playerLooks,
    rejected,
    playerLabels,
    byId,
    unnamedEnds,
    playerTeams,
  };
}

/** Log weight of the track's team (the tracker's guess) for the player's usual team; 0 when either is unknown. */
function teamLogRatio(ctx: LinkContext, playerId: string, b: TrackEnds): number {
  const agree = ctx.params.teamAgree;
  const want = ctx.playerTeams.get(playerId);
  if (agree === 0.5 || !want || (b.team !== "A" && b.team !== "B")) return 0;
  return b.team === want ? Math.log(agree / 0.5) : Math.log((1 - agree) / 0.5);
}

/** Was the player named shortly before `b` starts (so likely still on the field)? */
function recentlyNamed(ctx: LinkContext, playerId: string, b: TrackEnds): boolean {
  const { recentSec } = ctx.params;
  if (recentSec <= 0) return false;
  return (ctx.playerLabels.get(playerId) ?? []).some((l) => l.endT <= b.firstT && b.firstT - l.endT <= recentSec);
}

/** Is the player named on some other track while `b` is on screen? */
const busyDuring = (ctx: LinkContext, playerId: string, b: TrackEnds) =>
  (ctx.playerLabels.get(playerId) ?? []).some(
    (l) =>
      l.trackId !== b.trackId &&
      l.startT <= Math.min(b.lastT, b.firstT + ctx.params.busyWindowSec) &&
      b.firstT + ctx.params.busySlackSec <= l.endT,
  );

/**
 * The player's name that ended part way through a track (a swap) within swapSec before `b` starts, in the
 * same shot, if that is the last place they were named.
 */
function swappedOff(ctx: LinkContext, playerId: string, b: TrackEnds, after: number): TrackLabel | null {
  const { swapSec, swapPrior, busySlackSec } = ctx.params;
  if (swapPrior <= 0) return null;
  let found: TrackLabel | null = null;
  for (const l of ctx.playerLabels.get(playerId) ?? []) {
    if (l.trackId === b.trackId || l.endT <= after) continue;
    if (l.endT > b.firstT + busySlackSec || b.firstT - l.endT > swapSec) continue;
    const t = ctx.byId.get(l.trackId);
    if (!t || l.endT >= t.lastT - 0.2) continue; // ended with its track: an ordinary break
    if (ctx.sceneCuts.some((c) => l.endT < c && c <= b.firstT)) continue;
    if (!found || l.endT > found.endT) found = l;
  }
  return found;
}

/**
 * The named players an unlabelled track `b` might be, each weighed against "someone else". Players busy
 * elsewhere, or that the coach rejected for this track, are not candidates. `focus` is kept among the
 * options however unlikely (for "Find all"), unless it is not a candidate at all.
 */
export function queryFor(ctx: LinkContext, b: TrackEnds, focus?: string): Query | null {
  const { params } = ctx;
  const elseLike = elseLogLikelihood(b, ctx.aspect, params);
  const options = candidates(ctx, b, elseLike);
  if (options.length === 0) return null;
  const nearFrom = options.filter((o) => !o.far).map((o) => ({ playerId: o.playerId, track: ctx.byId.get(o.fromTrackId)! }));
  const elseLogWeight = logSumExp(Math.log(params.elsePrior) + elseLike, ...unnamedContinuations(ctx, b, nearFrom));
  const best = Math.max(elseLogWeight, ...options.map((o) => o.logWeight));
  let far = 0;
  const kept = options
    .sort((x, y) => y.logWeight - x.logWeight)
    .filter((o) => {
      if (o.playerId === focus) return true;
      if (o.logWeight < best - params.prune) return false;
      if (o.far && o.logWeight < elseLogWeight + Math.log(params.farMinRatio)) return false;
      return !o.far || ++far <= params.maxFarOptions;
    });
  if (kept.length === 0) return null;
  // Looked for among all of a player's names, so only for the few players kept.
  const named = kept.map((o) => (o.far ? { ...o, fromTrackId: closestNamedTrack(ctx, o.playerId, b) ?? o.fromTrackId } : o));
  return { track: b, options: named, elseLogWeight };
}

/**
 * The named players most likely to be `b`, best first, however unsure: for the "Who is this?" picker, where
 * choosing among three is quicker than finding a name in the roster. Same weights as the suggestions, with
 * players busy elsewhere at the time, or rejected for the track, left out.
 */
export function shortlist(ctx: LinkContext, b: TrackEnds, n = 3): string[] {
  return candidates(ctx, b, elseLogLikelihood(b, ctx.aspect, ctx.params))
    .sort((x, y) => y.logWeight - x.logWeight)
    .slice(0, n)
    .map((o) => o.playerId);
}

/**
 * Every named player `b` might be, unpruned: not rejected for it, not busy elsewhere while it is on screen. A far
 * option comes from their last named track here; `queryFor` finds the closest-looking one.
 */
function candidates(ctx: LinkContext, b: TrackEnds, elseLike: number): LinkOption[] {
  const { params, aspect } = ctx;
  const options: LinkOption[] = [];
  for (const playerId of ctx.playerLabels.keys()) {
    if (ctx.rejected.get(playerId)?.has(b.trackId)) continue;
    if (busyDuring(ctx, playerId, b)) continue;
    const look = ctx.playerLooks.get(playerId);
    const distance = lookDistance(b.look, look);
    const lookLog = (distance === null ? 0 : lookLogRatio(distance, params)) + teamLogRatio(ctx, playerId, b);
    // The player's most recent named track that ended before this one starts.
    let a: TrackEnds | undefined;
    for (const t of ctx.playersTracks.get(playerId) ?? []) if (t.trackId !== b.trackId && t.lastT < b.firstT) a = t;
    const near =
      a !== undefined &&
      b.firstT - a.lastT <= params.maxGapSec &&
      !ctx.sceneCuts.some((c) => a.lastT < c && c <= b.firstT) &&
      !endsOnSomeoneElse(a, look, params);
    const swapped = swappedOff(ctx, playerId, b, a?.lastT ?? -Infinity);
    if (swapped) {
      options.push({
        playerId,
        far: false,
        fromTrackId: swapped.trackId,
        logWeight: Math.log(params.swapPrior) + elseLike + lookLog,
      });
    } else if (near) {
      options.push({
        playerId,
        far: false,
        fromTrackId: a!.trackId,
        logWeight: linkLogLikelihood(a!, b, aspect, params) + lookLog,
      });
    } else if (distance !== null) {
      options.push({
        playerId,
        far: true,
        fromTrackId: a?.trackId ?? 0,
        logWeight: Math.log(recentlyNamed(ctx, playerId, b) ? params.recentPrior : params.farPrior) + elseLike + lookLog,
      });
    }
  }
  return options;
}

/** The named track's last seconds do not look like its player: the tracker swapped someone in. */
function endsOnSomeoneElse(a: TrackEnds, playerLook: number[] | undefined, params: LinkParams): boolean {
  const d = lookDistance(a.lastLook, playerLook);
  return d !== null && d > params.endLookMaxDistance;
}

/**
 * Log weights of `b` continuing each unnamed track that ended shortly before it, in the same shot, and that
 * is certainly not one of the players `b` might continue: it was on screen together with their named
 * track, or the coach said it is not them ("Not them" carries to where that track went). An unnamed track
 * that only started after the named player vanished, with no answer from the coach, may be that player.
 */
function unnamedContinuations(
  ctx: LinkContext,
  b: TrackEnds,
  nearFrom: { playerId: string; track: TrackEnds }[],
): number[] {
  const { params, aspect, unnamedEnds } = ctx;
  if (nearFrom.length === 0) return [];
  const from = b.firstT - params.maxGapSec;
  // First unnamed track that ended at or after `from` (they are sorted by lastT).
  let lo = 0;
  let hi = unnamedEnds.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (unnamedEnds[mid]!.lastT < from) lo = mid + 1;
    else hi = mid;
  }
  const out: number[] = [];
  for (let i = lo; i < unnamedEnds.length && unnamedEnds[i]!.lastT < b.firstT; i++) {
    const a = unnamedEnds[i]!;
    if (a.trackId === b.trackId) continue;
    if (!nearFrom.some((n) => overlap(n.track, a) || ctx.rejected.get(n.playerId)?.has(a.trackId))) continue;
    if (ctx.sceneCuts.some((c) => a.lastT < c && c <= b.firstT)) continue;
    const d = lookDistance(a.look, b.look);
    out.push(
      Math.log(params.unnamedPrior) + linkLogLikelihood(a, b, aspect, params) + (d === null ? 0 : lookLogRatio(d, params)),
    );
  }
  return out;
}

/** The player's named track whose look is closest to `b`'s: what the coach can compare it with. */
function closestNamedTrack(ctx: LinkContext, playerId: string, b: TrackEnds): number | null {
  let best: { id: number; d: number } | null = null;
  for (const l of ctx.playerLabels.get(playerId) ?? []) {
    const d = lookDistance(ctx.byId.get(l.trackId)?.look, b.look);
    if (d !== null && (!best || d < best.d)) best = { id: l.trackId, d };
  }
  return best?.id ?? null;
}

/** Posterior of each option of one query on its own (index `options.length` is "someone else"). */
export function queryPosterior(q: Query): number[] {
  const all = [...q.options.map((o) => o.logWeight), q.elseLogWeight];
  const total = logSumExp(...all);
  return all.map((x) => Math.exp(x - total));
}

/**
 * Enumerations larger than this many search steps are not attempted: the cluster falls back to each track's
 * own posterior, and a name another overlapping track might also be is then not suggested.
 */
const SEARCH_BUDGET = 200_000;
/**
 * A cluster whose unconstrained size is more than e^this times the budget is not walked at all: the
 * exclusions (a player in one place at a time) never cut it down that far.
 */
const LOG_SIZE_SLACK = 2;

/** Tracks that are on screen at the same time, so cannot both be the same player. */
export const overlap = (a: TrackEnds, b: TrackEnds) => a.firstT <= b.lastT && b.firstT <= a.lastT;

/**
 * Posterior of each option of each query in one cluster of queries that compete for the same players
 * (index `options.length` is "someone else"), or null when the cluster is too big to enumerate.
 */
function clusterPosterior(queries: Query[]): number[][] | null {
  // Every combination is at most the product of the choices; when even a fraction of that is over the
  // budget, the walk would only run out of it.
  const logSize = queries.reduce((s, q) => s + Math.log(q.options.length + 1), 0);
  if (logSize > Math.log(SEARCH_BUDGET) + LOG_SIZE_SLACK) return null;
  // Per query: each named player it might be, then "someone else" (player null).
  const choices = queries.map((q) => [
    ...q.options.map((o) => ({
      player: o.playerId as string | null,
      logWeight: o.logWeight,
    })),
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
      if (player) {
        const list = assigned.get(player);
        if (list) list.push(q.track);
        else assigned.set(player, [q.track]);
      }
      walk(i + 1, logW + logWeight);
      if (player) assigned.get(player)!.pop();
    });
  };
  walk(0, 0);
  if (overBudget) return null;
  return totals.map((row) => row.map((x) => Math.exp(x - grand)));
}

/**
 * Each query's own posterior, with a player taken out of a query (their mass moved to "someone else") when
 * another overlapping query in the cluster might also be them: without the joint, neither can be sure.
 */
function guardedPosterior(cluster: Query[], params: LinkParams): number[][] {
  const own = cluster.map(queryPosterior);
  return cluster.map((q, i) => {
    const row = [...own[i]!];
    q.options.forEach((o, k) => {
      const contested = cluster.some(
        (r, j) =>
          j !== i &&
          overlap(q.track, r.track) &&
          r.options.some((p, m) => p.playerId === o.playerId && own[j]![m]! >= params.minRunnerUp),
      );
      if (contested) {
        row[row.length - 1]! += row[k]!;
        row[k] = 0;
      }
    });
    return row;
  });
}

/** One track's share of one player: `row[k]` of its posterior. */
interface Claim {
  track: TrackEnds;
  cluster: Query[];
  row: number[];
  k: number;
}

/**
 * Posterior of every option of every query, weighing tracks on screen together jointly (a player is in
 * one place at a time). A cluster too big to enumerate falls back to `fallback`.
 *
 * A faint look-only option does not join its track to the others with that player (`clusters`), and can still
 * grow in its own cluster once the likelier players are taken there. So across clusters the likelier of two tracks
 * on screen together keeps the player, and the other only gets what is left of them.
 */
export function jointPosteriors(
  queries: Query[],
  params: LinkParams,
  fallback: (cluster: Query[]) => number[][] = (cluster) => cluster.map(queryPosterior),
): Map<Query, number[]> {
  const out = new Map<Query, number[]>();
  const claims = new Map<string, Claim[]>();
  for (const cluster of clusters(queries, params)) {
    const posterior = clusterPosterior(cluster) ?? fallback(cluster);
    cluster.forEach((q, i) => {
      const row = posterior[i] ?? [];
      out.set(q, row);
      q.options.forEach((o, k) => {
        const claim = { track: q.track, cluster, row, k };
        const list = claims.get(o.playerId);
        if (list) list.push(claim);
        else claims.set(o.playerId, [claim]);
      });
    });
  }
  for (const list of claims.values()) {
    list.sort((a, b) => b.row[b.k]! - a.row[a.k]!);
    for (const [i, c] of list.entries()) {
      const p = c.row[c.k]!;
      let left = p;
      for (let j = 0; j < i; j++) {
        const o = list[j]!;
        const room = 1 - o.row[o.k]!;
        if (room < left && o.cluster !== c.cluster && overlap(o.track, c.track)) left = room;
      }
      if (left === p) continue;
      c.row[c.k] = left;
      c.row[c.row.length - 1]! += p - left;
    }
  }
  return out;
}

/**
 * When a labelled track breaks, the tracker starts a new, unlabelled track for the same player nearby.
 * For each unlabelled track, work out how likely each named player that went missing shortly before it is
 * to be it (against "someone else"), and, when the worker read how players look, each named player that
 * looks like it, however long ago they were last seen. Suggest the name when that is near certain, or the
 * top two names when it is one of two. Players already placed elsewhere at the time, or that the coach
 * rejected for the track, are not candidates. Suggestions are for the coach to confirm, never applied on
 * their own.
 *
 * `aspect` is the frame's width over its height: boxes are normalized, so distances need it.
 */
export function suggestLabels(
  tracks: TrackEnds[],
  labels: TrackLabel[],
  sceneCuts: number[],
  aspect: number,
  params: LinkParams = DEFAULT_LINKS,
  rejected: Map<string, Set<number>> = new Map(),
): Map<number, Suggestion> {
  const ctx = linkContext(tracks, labels, sceneCuts, aspect, params, rejected);
  const queries: Query[] = [];
  for (const b of tracks) {
    if (labelAt(labels, b.trackId, b.firstT)) continue;
    const q = queryFor(ctx, b);
    if (q) queries.push(q);
  }

  const out = new Map<number, Suggestion>();
  for (const [q, posterior] of jointPosteriors(queries, params, (cluster) => guardedPosterior(cluster, params))) {
    const suggestion = suggestionFrom(q, posterior, params);
    if (suggestion) out.set(q.track.trackId, suggestion);
  }
  return out;
}

/**
 * Queries that could take the same player at the same time, grouped. Only near options, and far ones at
 * least minRunnerUp likely on their own, join queries: faint look-only options would chain tracks across
 * the whole film into one cluster too big to weigh jointly.
 */
function clusters(queries: Query[], params: LinkParams): Query[][] {
  const parent = queries.map((_, i) => i);
  const find = (i: number): number => {
    const p = parent[i]!;
    if (p === i) return i;
    return (parent[i] = find(p));
  };
  const byPlayer = new Map<string, number[]>();
  queries.forEach((q, i) => {
    const own = queryPosterior(q);
    q.options.forEach((o, k) => {
      if (o.far && own[k]! < params.minRunnerUp) return;
      const others = byPlayer.get(o.playerId) ?? [];
      for (const j of others) if (overlap(q.track, queries[j]!.track)) parent[find(i)] = find(j);
      others.push(i);
      byPlayer.set(o.playerId, others);
    });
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
    .map(({ o, p }): SuggestionOption => ({
      playerId: o.playerId,
      fromTrackId: o.fromTrackId,
      confidence: p,
    }));
  const [first, second] = ranked;
  if (!first) return null;
  if (first.confidence >= params.nameThreshold) return first;
  if (second && second.confidence >= params.minRunnerUp && first.confidence + second.confidence >= params.choiceThreshold) {
    return { ...first, alternative: second };
  }
  return null;
}
