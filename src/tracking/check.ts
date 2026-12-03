/**
 * The naming check: how much of a film a coach names correctly with a few clicks per point, using only what
 * the app offers. The coach's finished names (one team's players) are the answer key; a point is a shot (the
 * stretch between two scene cuts).
 *
 * A simulated coach names each point in order, with every earlier point already done, and stops when the
 * point's click budget is spent:
 *
 * - every link suggestion (`suggestLabels`) on one of the coach's tracks is answered: right (alone or as one
 *   of two offered) is one click and names the whole track, wrong is a "Not them" click;
 * - with nothing right to accept, "Name everyone here" (`solveMoment`) proposes a set at the moment with the
 *   most unnamed people (all of them, not only the coach's): each wrong proposal is turned down (a click) and
 *   the set is confirmed (a click), only when the budget covers all of that;
 * - otherwise the coach names one of their tracks by hand (two clicks: the box, then the name).
 *
 * The coach checks each name before accepting it, so a wrong name gets in only where the app names more than
 * the coach saw: a whole track whose later part is someone else (a tracker swap) or nobody the coach named.
 * Scores are in player-seconds, so a long track counts more than a fragment:
 *
 * - named: the coach's player-seconds the run names right, out of all of them;
 * - wrong: player-seconds named to the wrong player (or on time the coach left unnamed), out of all named;
 * - clicks per point, with the budget and to name everything;
 * - throws: thrower and receiver of each throw from the run's names, against the coach's (picks included).
 */
import type { TrackEnds, TrackLabel } from "./labels";
import { DEFAULT_LINKS, linkContext, suggestLabels, type LinkParams } from "./links";
import { learnLooks } from "./look-metric";
import { busiestMoment } from "./progress";
import { solveMoment, type SolverParams } from "./solver";

/** One throw: the tracker's tracks at both ends and the coach's players there. */
export interface CheckThrow {
  flightId: number;
  /** Release time (or the flight's start) and catch time, file clock. */
  releaseT: number;
  catchT: number;
  /** The tracker's thrower and receiver tracks (its first guess, before any pick). */
  throwerTrack: number | null;
  receiverTrack: number | null;
  /** The coach's thrower and receiver (from names and picks), null where unknown. */
  thrower: string | null;
  receiver: string | null;
  throwerPicked: boolean;
  receiverPicked: boolean;
}

export interface CheckOptions {
  /** Clicks per point; Infinity names everything. */
  budget: number;
  /** "Name everyone here" threshold (`solveMoment` minLogOdds); null leaves sets out. */
  setMinLogOdds: number | null;
  solver?: SolverParams;
  hidden?: ReadonlySet<number>;
}

export interface CheckScore {
  points: number;
  truthSec: number;
  rightSec: number;
  namedSec: number;
  wrongSec: number;
  clicks: number;
  /** Clicks by what they were spent on. */
  suggestClicks: number;
  setClicks: number;
  handClicks: number;
  throws: { thrower: Tally; receiver: Tally; picked: Tally };
}

export interface Tally {
  right: number;
  of: number;
}

const HAND_CLICKS = 2;

/** Seconds of [a0, a1] and [b0, b1] in common. */
const common = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

/** The player of a track at time t in a list of labels, if any. */
function playerAt(byTrack: ReadonlyMap<number, TrackLabel[]>, trackId: number | null, t: number): string | null {
  if (trackId === null) return null;
  return byTrack.get(trackId)?.find((l) => l.startT <= t && t <= l.endT)?.playerId ?? null;
}

const groupByTrack = (labels: readonly TrackLabel[]) => {
  const out = new Map<number, TrackLabel[]>();
  for (const l of labels) out.set(l.trackId, [...(out.get(l.trackId) ?? []), l]);
  return out;
};

/** Score names given (`given`) against the coach's (`truth`), in player-seconds. */
export function scoreTime(truth: readonly TrackLabel[], given: readonly TrackLabel[]) {
  const truthBy = groupByTrack(truth);
  let truthSec = 0;
  let rightSec = 0;
  let namedSec = 0;
  for (const l of truth) truthSec += l.endT - l.startT;
  for (const g of given) {
    namedSec += g.endT - g.startT;
    for (const t of truthBy.get(g.trackId) ?? []) if (t.playerId === g.playerId) rightSec += common(g.startT, g.endT, t.startT, t.endT);
  }
  return { truthSec, rightSec, namedSec, wrongSec: namedSec - rightSec };
}

/** Thrower and receiver from the given names, against the coach's. */
export function scoreThrows(throws: readonly CheckThrow[], given: readonly TrackLabel[]): CheckScore["throws"] {
  const by = groupByTrack(given);
  const thrower: Tally = { right: 0, of: 0 };
  const receiver: Tally = { right: 0, of: 0 };
  const picked: Tally = { right: 0, of: 0 };
  for (const th of throws) {
    if (th.thrower) {
      const ok = playerAt(by, th.throwerTrack, th.releaseT) === th.thrower;
      thrower.of++;
      if (ok) thrower.right++;
      if (th.throwerPicked) {
        picked.of++;
        if (ok) picked.right++;
      }
    }
    if (th.receiver) {
      const ok = playerAt(by, th.receiverTrack, th.catchT) === th.receiver;
      receiver.of++;
      if (ok) receiver.right++;
      if (th.receiverPicked) {
        picked.of++;
        if (ok) picked.right++;
      }
    }
  }
  return { thrower, receiver, picked };
}

/**
 * Name the film as the simulated coach would, point by point, within the click budget. Returns the names
 * given (each a whole track) and the clicks spent.
 */
export function simulateNaming(
  tracks: readonly TrackEnds[],
  truthLabels: readonly TrackLabel[],
  sceneCuts: readonly number[],
  aspect: number,
  params: LinkParams = DEFAULT_LINKS,
  { budget, setMinLogOdds, solver, hidden = new Set() }: CheckOptions,
) {
  const visible = tracks.filter((t) => !hidden.has(t.trackId));
  const truthBy = groupByTrack(truthLabels);
  // A track is the coach's when they named it where it starts (the name a glance at the box gives).
  const truth = new Map<number, string>();
  for (const t of visible) {
    const p = playerAt(truthBy, t.trackId, t.firstT);
    if (p) truth.set(t.trackId, p);
  }
  const cuts = [...sceneCuts].sort((a, b) => a - b);
  const shotOf = (t: number) => {
    let i = 0;
    while (i < cuts.length && cuts[i]! <= t) i++;
    return i;
  };
  const byShot = new Map<number, TrackEnds[]>();
  for (const t of visible) {
    const s = shotOf(t.firstT);
    byShot.set(s, [...(byShot.get(s) ?? []), t]);
  }

  const given: TrackLabel[] = [];
  const rejected = new Map<string, Set<number>>();
  const reject = (playerId: string, trackId: number) => rejected.set(playerId, (rejected.get(playerId) ?? new Set()).add(trackId));
  const seen: TrackEnds[] = [];
  let points = 0;
  let suggestClicks = 0;
  let setClicks = 0;
  let handClicks = 0;
  const name = (t: TrackEnds, playerId: string) =>
    given.push({ id: `g${t.trackId}`, trackId: t.trackId, playerId, startT: t.firstT, endT: t.lastT });

  for (const shot of [...byShot.keys()].sort((a, b) => a - b)) {
    const inShot = byShot.get(shot)!;
    const todo = new Set(inShot.filter((t) => truth.has(t.trackId)).map((t) => t.trackId));
    if (todo.size === 0) continue;
    points++;
    let spent = 0;
    const left = () => budget - spent;
    const learned = learnLooks([...seen, ...inShot], given, cuts, params);
    const byId = new Map(learned.tracks.map((t) => [t.trackId, t]));
    const pool = learned.tracks;
    const named = new Set(given.map((g) => g.trackId));

    while (todo.size > 0 && left() > 0) {
      // Suggestions first.
      let right = 0;
      const suggestions = suggestLabels(pool, given, cuts, aspect, learned.params, rejected);
      for (const id of [...todo].sort((a, b) => a - b)) {
        const s = suggestions.get(id);
        if (!s || left() <= 0) continue;
        spent++;
        suggestClicks++;
        const want = truth.get(id)!;
        if (s.playerId === want || s.alternative?.playerId === want) {
          name(byId.get(id)!, want);
          named.add(id);
          todo.delete(id);
          right++;
        } else {
          reject(s.playerId, id);
          if (s.alternative) reject(s.alternative.playerId, id);
        }
      }
      if (right > 0 || todo.size === 0 || left() <= 0) continue;

      // A set at the busiest moment of everyone unnamed in the point.
      if (setMinLogOdds !== null) {
        const unnamed = inShot.filter((t) => !named.has(t.trackId));
        const at = busiestMoment(
          unnamed.map((t) => [t.firstT, t.lastT] as const),
          -Infinity,
          Infinity,
        );
        const here = at ? unnamed.filter((t) => t.firstT <= at.t && at.t <= t.lastT).map((t) => byId.get(t.trackId)!) : [];
        if (here.length > 1) {
          const ctx = linkContext(pool, given, cuts, aspect, learned.params, rejected);
          const picks = solveMoment(here, given, ctx.playerLooks, ctx.playerTeams, {
            params: learned.params,
            solver,
            rejected,
            minLogOdds: setMinLogOdds,
          });
          const rightPicks = picks.filter((p) => truth.get(p.trackId) === p.playerId);
          const cost = picks.length - rightPicks.length + 1;
          if (rightPicks.length > 0 && cost <= left()) {
            spent += cost;
            setClicks += cost;
            for (const p of picks) {
              if (truth.get(p.trackId) === p.playerId) {
                name(byId.get(p.trackId)!, p.playerId);
                named.add(p.trackId);
                todo.delete(p.trackId);
              } else reject(p.playerId, p.trackId);
            }
            continue;
          }
        }
      }

      // By hand: the coach's longest unnamed track in the point.
      if (left() < HAND_CLICKS) break;
      const t = [...todo].map((id) => byId.get(id)!).reduce((a, b) => (b.lastT - b.firstT > a.lastT - a.firstT ? b : a));
      spent += HAND_CLICKS;
      handClicks += HAND_CLICKS;
      name(t, truth.get(t.trackId)!);
      named.add(t.trackId);
      todo.delete(t.trackId);
    }
    seen.push(...inShot.filter((t) => named.has(t.trackId)));
  }
  return { given, points, suggestClicks, setClicks, handClicks };
}

/** Run the check: simulate the coach within the budget and score the names it gave. */
export function runCheck(
  tracks: readonly TrackEnds[],
  truthLabels: readonly TrackLabel[],
  sceneCuts: readonly number[],
  aspect: number,
  throws: readonly CheckThrow[],
  params: LinkParams,
  options: CheckOptions,
): CheckScore {
  const hidden = options.hidden ?? new Set<number>();
  const truth = truthLabels.filter((l) => !hidden.has(l.trackId));
  const sim = simulateNaming(tracks, truth, sceneCuts, aspect, params, options);
  const clicks = sim.suggestClicks + sim.setClicks + sim.handClicks;
  return {
    points: sim.points,
    ...scoreTime(truth, sim.given),
    clicks,
    suggestClicks: sim.suggestClicks,
    setClicks: sim.setClicks,
    handClicks: sim.handClicks,
    throws: scoreThrows(throws, sim.given),
  };
}
