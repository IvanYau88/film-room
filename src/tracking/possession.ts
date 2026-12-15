/**
 * Which team has the disc, throw by throw, and which end it attacks. The tactics numbers (stack, lanes, help)
 * all need to know who is on offence, and one throw cannot say: the tracker often names the marker as the
 * thrower, because the marker stands nearer the disc's first seen point.
 *
 * So the throws of a point are read together. Within a point each team attacks one end, so a throw's clues
 * must agree with one assignment of ends to teams: the shirt of whoever it reached, the side of the disc the
 * other players stand on (they are downfield of it), and who moves first (`leadAt`: a defender follows the
 * player they guard, so the offence's moves come a moment before the defence's). The best run of "same team" and
 * "turnover" over the point's throws is found for both assignments (Viterbi) and the better one kept, with
 * how much better it is as the sureness the coach sees.
 *
 * An estimate from positions and shirt colours: it proposes, the coach's answer wins.
 */
import type { FieldSpec, Vec2 } from "./field";
import { positionAt, type Paths } from "./cut-timing";
import type { Team } from "./field-metrics";

export type End = "A" | "B";

/** A throw as possession reads it: where it went and who stood where when it was let go. */
export interface PossessionThrow {
  flightId: number;
  startT: number;
  endT: number;
  from: Vec2;
  to: Vec2;
  /** Shirt of the tracker's thrower and receiver, null when it found nobody or could not read the shirt. */
  throwerTeam: Team | null;
  receiverTeam: Team | null;
  /** The player of each team at the hand it left and where it came down (`atEnd`). */
  throwerBy: Record<Team, number | null>;
  receiverBy: Record<Team, number | null>;
  /** Everyone in play when it was thrown, field metres. */
  players: readonly { team: Team | null; at: Vec2 }[];
  /** A pull starts a point: the team that catches it has the disc. */
  pull: boolean;
  /** Who moved first around the throw (`leadAt`), null when too few pairs were in view. */
  lead?: number | null;
  /** The coach's answer for who had the disc, when given. */
  coach?: Team | null;
}

export interface PossessionCall {
  flightId: number;
  startT: number;
  endT: number;
  /** The team that threw it. */
  team: Team;
  /** The end zone that team scores in. */
  attacks: End;
  /** 0.5 (a coin flip) to 1. */
  sure: number;
}

export interface PossessionParams {
  /** How often the tracker's receiver and thrower wear the throwing team's shirt. */
  receiverRight: number;
  throwerRight: number;
  /** How often most of the other players are on the attacking side of the disc, when clearly on one side. */
  sideRight: number;
  /** Metres the others' middle must be from the disc along the field before its side says anything. */
  sideMinM: number;
  /** Chance that the disc changes teams between two throws of a point. */
  turnover: number;
  /** Log-odds per unit of `leadAt`, and the most one throw's reading may count. */
  leadWeight: number;
  leadMax: number;
}

export const DEFAULT_POSSESSION: PossessionParams = {
  receiverRight: 0.75,
  throwerRight: 0.5,
  sideRight: 0.85,
  sideMinM: 4,
  turnover: 0.12,
  leadWeight: 25,
  leadMax: 1.5,
};

const other = (t: Team): Team => (t === "A" ? "B" : "A");
const otherEnd = (e: End): End => (e === "A" ? "B" : "A");

/** Metres along the field from the disc to the middle of everyone more than a mark's distance from it. */
export function sideOfDisc(disc: Vec2, players: readonly { at: Vec2 }[]): number | null {
  const away = players.filter((p) => Math.hypot(p.at[0] - disc[0], p.at[1] - disc[1]) > 4).map((p) => p.at[0] - disc[0]);
  if (away.length < 6) return null;
  const s = away.sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Seconds before and after a moment whose movement is read: short enough to stay inside one possession. */
export const LEAD_WINDOW = { before: 6, after: 3 } as const;
/** How far behind the player they guard a defender's movement is looked for, seconds. */
const LEAD_LAG_SEC = 0.5;
/** Opponents closer than this are taken to be a pair. */
const LEAD_PAIR_M = 5;
const LEAD_STEP_SEC = 0.2;
const LEAD_HALF_SEC = 0.25;

/**
 * Who moves first: over every pair of close opponents, how well B's velocity half a second later follows A's,
 * less how well A's follows B's, as a share of both. Above 0 team A leads (is on offence), below 0 team B.
 * Needs no disc and no names. On the BBQ v Dreadnought film it named the right team on 54 of 61 throws read by
 * eye, and 80 to 93% at every window and lag tried.
 */
export function leadAt(paths: Paths, teams: ReadonlyMap<number, Team | null>, t: number): number | null {
  const near = (id: number) => paths.get(id)!.some((p) => p.length && p[0]!.t <= t + LEAD_WINDOW.after && p.at(-1)!.t >= t - LEAD_WINDOW.before);
  const ids = [...paths.keys()].filter((id) => teams.get(id) && near(id));
  const a = ids.filter((id) => teams.get(id) === "A");
  const b = ids.filter((id) => teams.get(id) === "B");
  const velocity = (id: number, at: number): Vec2 | null => {
    const p = positionAt(paths.get(id), at - LEAD_HALF_SEC);
    const q = positionAt(paths.get(id), at + LEAD_HALF_SEC);
    return p && q ? [(q[0] - p[0]) / (2 * LEAD_HALF_SEC), (q[1] - p[1]) / (2 * LEAD_HALF_SEC)] : null;
  };
  let lead = 0;
  let size = 0;
  for (let at = t - LEAD_WINDOW.before; at <= t + LEAD_WINDOW.after; at += LEAD_STEP_SEC) {
    const read = (id: number) => ({ p: positionAt(paths.get(id), at), now: velocity(id, at), next: velocity(id, at + LEAD_LAG_SEC) });
    const as = a.map(read);
    const bs = b.map(read);
    for (const x of as) {
      if (!x.p || !x.now || !x.next) continue;
      for (const y of bs) {
        if (!y.p || !y.now || !y.next || Math.hypot(x.p[0] - y.p[0], x.p[1] - y.p[1]) > LEAD_PAIR_M) continue;
        lead += x.now[0] * y.next[0] + x.now[1] * y.next[1] - (y.now[0] * x.next[0] + y.now[1] * x.next[1]);
        size += Math.hypot(x.now[0], x.now[1]) * Math.hypot(y.next[0], y.next[1]) + Math.hypot(y.now[0], y.now[1]) * Math.hypot(x.next[0], x.next[1]);
      }
    }
  }
  return size > 0 ? lead / size : null;
}

/** At a pull, players within this distance along the field of the disc are the line that pulls. */
const PULL_LINE_M = 15;

/** Log-likelihood of one throw's clues if `team` threw it while attacking `attacks`. */
function fit(t: PossessionThrow, team: Team, attacks: End, p: PossessionParams): number {
  if (t.coach) return t.coach === team ? 0 : -50;
  let ll = 0;
  const shirt = (seen: Team | null, right: number) => (seen ? Math.log(seen === team ? right : 1 - right) : 0);
  if (t.pull) {
    // The pull is thrown toward the end its team attacks, by the team lined up beside the disc.
    ll += Math.log((t.to[0] > t.from[0] ? "B" : "A") === attacks ? 0.97 : 0.03);
    const beside = t.players.filter((x) => Math.abs(x.at[0] - t.from[0]) <= PULL_LINE_M);
    const ours = beside.filter((x) => x.team === team).length;
    const theirs = beside.filter((x) => x.team === other(team)).length;
    if (ours + theirs >= 3 && ours !== theirs) ll += Math.log(ours > theirs ? 0.95 : 0.05);
    return ll;
  }
  ll += shirt(t.receiverTeam, p.receiverRight) + shirt(t.throwerTeam, p.throwerRight);
  if (t.lead !== undefined && t.lead !== null) {
    const odds = Math.max(-p.leadMax, Math.min(p.leadMax, p.leadWeight * t.lead)) * (team === "A" ? 1 : -1);
    ll += -Math.log1p(Math.exp(-odds));
  }
  const side = sideOfDisc(t.from, t.players);
  if (side !== null && Math.abs(side) >= p.sideMinM) {
    ll += Math.log((side > 0 ? "B" : "A") === attacks ? p.sideRight : 1 - p.sideRight);
  }
  return ll;
}

const logAdd = (a: number, b: number) => (a > b ? a + Math.log1p(Math.exp(b - a)) : b + Math.log1p(Math.exp(a - b)));
const TEAMS: readonly Team[] = ["A", "B"];

/** Who threw each throw of one point. `throws` are in film order, from the pull to the last throw of the point. */
export function possessionInPoint(throws: readonly PossessionThrow[], params: PossessionParams = DEFAULT_POSSESSION): PossessionCall[] {
  if (!throws.length) return [];
  // For each assignment of ends (team A attacks `endOfA`): forward and backward sums over who has the disc.
  const runs = (["A", "B"] as const).map((endOfA) => {
    const end = (team: Team): End => (team === "A" ? endOfA : otherEnd(endOfA));
    const e = throws.map((t) => TEAMS.map((team) => fit(t, team, end(team), params)));
    const step = (k: number, from: number, to: number) => {
      // A pull changes hands by rule.
      const change = throws[k]!.pull ? 0.97 : params.turnover;
      return Math.log(from === to ? 1 - change : change);
    };
    const f = e.map(() => [0, 0]);
    const b = e.map(() => [0, 0]);
    for (const s of [0, 1]) f[0]![s] = Math.log(0.5) + e[0]![s]!;
    for (let k = 1; k < e.length; k++) {
      for (const s of [0, 1]) f[k]![s] = e[k]![s]! + logAdd(f[k - 1]![0]! + step(k - 1, 0, s), f[k - 1]![1]! + step(k - 1, 1, s));
    }
    for (let k = e.length - 2; k >= 0; k--) {
      for (const s of [0, 1]) b[k]![s] = logAdd(step(k, s, 0) + e[k + 1]![0]! + b[k + 1]![0]!, step(k, s, 1) + e[k + 1]![1]! + b[k + 1]![1]!);
    }
    return { end, total: logAdd(f.at(-1)![0]!, f.at(-1)![1]!), post: f.map((x, k) => [x[0]! + b[k]![0]!, x[1]! + b[k]![1]!]) };
  });
  const all = logAdd(runs[0]!.total, runs[1]!.total);
  return throws.map((t, k) => {
    let best = { p: -1, team: "A" as Team, attacks: "A" as End };
    for (const run of runs) {
      for (const [s, team] of TEAMS.entries()) {
        const p = Math.exp(run.post[k]![s]! - all);
        if (p > best.p) best = { p, team, attacks: run.end(team) };
      }
    }
    return { flightId: t.flightId, startT: t.startT, endT: t.endT, team: best.team, attacks: best.attacks, sure: best.p };
  });
}

/** A point's first throw this long is its pull, even when the far team was out of the picture. */
export const FIRST_THROW_PULL_M = 50;

/** The throws split into points: a pull, a goal the coach marked, or a cut in the film starts the next one. */
export function pointsOf(throws: readonly PossessionThrow[], breaks: readonly number[]): PossessionThrow[][] {
  const sorted = [...throws].sort((a, b) => a.startT - b.startT);
  const out: PossessionThrow[][] = [];
  let prev = -Infinity;
  for (const t of sorted) {
    const first = !out.length || t.pull || breaks.some((b) => b > prev && b <= t.startT);
    if (first) out.push([]);
    const long = Math.hypot(t.to[0] - t.from[0], t.to[1] - t.from[1]) >= FIRST_THROW_PULL_M;
    out.at(-1)!.push(first && long ? { ...t, pull: true } : t);
    prev = t.endT;
  }
  return out;
}

/** Who has the disc, and where it is, over a stretch between two throws. */
export interface Hold {
  fromT: number;
  toT: number;
  team: Team;
  attacks: End;
  /** Who held it, when they were tracked. */
  holderId: number | null;
  /** Where the disc was first seen leaving: a little off, as it is in the air. */
  disc: Vec2;
  /** The throw that ended it. */
  flightId: number;
  sure: number;
}

/** A throw starting this near where the last one ended is the catcher's: nothing was missed between them. */
export const SAME_SPOT_M = 6;
/** Longer than this between a catch and the next throw is a stoppage, or a throw the tracker missed. */
export const MAX_HOLD_SEC = 12;
/** With no link to the throw before, the thrower is taken to have held the disc this long. */
export const LEAD_HOLD_SEC = 2;

/**
 * The stretches when the disc's spot is known: from a catch to the next throw when that throw starts where the
 * last one was caught or comes from the same player, else only the last moments before a release. Where throws were missed nothing is claimed.
 */
export function holdsOf(throws: readonly PossessionThrow[], calls: ReadonlyMap<number, PossessionCall>): Hold[] {
  const out: Hold[] = [];
  for (const [k, t] of throws.entries()) {
    const call = calls.get(t.flightId);
    if (!call || t.pull) continue;
    const before = throws[k - 1];
    const prior = before ? calls.get(before.flightId) : undefined;
    const linked =
      before !== undefined &&
      prior?.team === call.team &&
      !before.pull &&
      t.startT - before.endT <= MAX_HOLD_SEC &&
      (Math.hypot(before.to[0] - t.from[0], before.to[1] - t.from[1]) <= SAME_SPOT_M ||
        (before.receiverBy[call.team] !== null && before.receiverBy[call.team] === t.throwerBy[call.team]));
    const fromT = linked ? before.endT : Math.max(before?.endT ?? -Infinity, t.startT - LEAD_HOLD_SEC);
    if (t.startT - fromT < 0.3) continue;
    out.push({ fromT, toT: t.startT, team: call.team, attacks: call.attacks, holderId: t.throwerBy[call.team], disc: t.from, flightId: t.flightId, sure: call.sure });
  }
  return out;
}

/** Metres downfield of the disc: along the field toward the end being attacked. */
export function downfield(attacks: End, disc: Vec2, at: Vec2): number {
  return attacks === "B" ? at[0] - disc[0] : disc[0] - at[0];
}

/** Whether a place is in the end zone being attacked. */
export function inAttackedZone(field: Pick<FieldSpec, "length" | "endzone">, attacks: End, at: Vec2): boolean {
  return attacks === "B" ? at[0] >= field.length - field.endzone : at[0] <= field.endzone;
}

export const defence = other;
