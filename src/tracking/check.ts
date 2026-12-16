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
 * - with nothing right to accept (or first, with `order` "set-first"), "Name everyone here" proposes a set in
 *   the point, exactly as the app does (`proposeMoment`): each wrong proposal is turned down (a click) and the
 *   set is confirmed (a click), only when the budget covers all of that;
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
import type { SwapCheck } from "./swaps";
import { DEFAULT_LINKS, linkContext, lookDistance, shortlist, suggestLabels, type LinkParams } from "./links";
import { lookGroups, MEET_MIN_SEC } from "./meet";
import { DEFAULT_FIND, findPlayer } from "./find";
import { DEFAULT_LOOK_METRIC, learnLooks, type LookMetricParams } from "./look-metric";
import { findNumbers } from "./numbers";
import { proposeMoment } from "./moment";
import { GAIN_SHORTLIST, namingGains } from "./gain";
import { MIN_UNNAMED_SEC, namingQueue } from "./queue";
import { opponentScores } from "./opponent-guess";
import type { MomentNumbers, SolverParams } from "./solver";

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
  /** Work "Find all" after a first pass of `seedPerPoint` clicks a point; null names point by point only. */
  find?: { seedPerPoint: number; rounds: number } | null;
  /**
   * The team's roster with jersey numbers: "Find all" then weighs number reads (`numbers.ts`) as the app does,
   * and is worked for every numbered player (from "Name by number"), named yet or not.
   */
  roster?: ReadonlyArray<{ id: string; team?: string; number?: string }>;
  /** "Name everyone here" weighs roster numbers (`MomentNumbers`) at these log-odds; null leaves them out. */
  numberLogOdds?: number | null;
  /** Tracks off the field from the field mapping (`offFieldTracks`): sets leave them out, as the app does. */
  offField?: ReadonlySet<number>;
  /** Tracks the coach marked as the other team (among `hidden`): the app's opponent guess learns from them. */
  opponentTracks?: readonly number[];
  /** Whether sets leave `offField` out (the app since it did); false still scores on the field only. */
  setsSkipOffField?: boolean;
  /** What the coach tries first in a point: the suggestions (as the app lists them) or "Name everyone here". */
  order?: "suggest-first" | "set-first";
  /**
   * Which track the coach names by hand: the longest left in the point, or the one whose name would bring the
   * most film through the link model (`gain.ts`), as the queue offers it. Both cost a click on the box and one on
   * the name. "queue" is "Name players" kept to the point: the app pauses on each track in its own order (every
   * unnamed track, not only the coach's), so the box costs nothing; the coach presses 1 to 3 when the player is
   * among the picker's likely names (a click), finds them in the roster otherwise (counted as two), or skips a
   * track they would not name (a click).
   */
  handPick?: "longest" | "gain" | "queue";
  /** Most picks one "Name everyone here" set offers (`MomentInput.maxPicks`): the app's when not given, null for all. */
  setMaxPicks?: number | null;
  /**
   * Who was there (the film's attendance): every candidate list (suggestions, "Name everyone here", "Find all",
   * number reads) offers only them, as if the coach had said "Not them" to everyone else on every track.
   */
  present?: ReadonlySet<string> | null;
  /** Who was on the field each point, by shot (`shotIndex`): a point's candidate lists offer only them. */
  lines?: ReadonlyMap<number, ReadonlySet<string>> | null;
  /** "Name everyone here" by the look margin (`solveMoment` `margin`) instead of `setMinLogOdds`. */
  setMargin?: number | null;
  /**
   * "Meet the team" first: the film's looks in `groups` groups, each shown as its `shown` most typical tracks.
   * The coach names a group for the player most of them are (2 clicks), says "Not them" to each one who is not
   * (a click each), or skips a group that is nobody's (a click); then names point by point.
   */
  meetTeam?: { groups: number; shown: number } | null;
  /**
   * A set's pick on a track the coach never named: "wrong" counts it as a wrong proposal (a "Not them", a click),
   * as the check always has; "skip" leaves it out, neither right nor wrong, since the answer key cannot say.
   */
  unknownPicks?: "wrong" | "skip";
  /** The per-film look metric's settings (`learnLooks`), when not the app's. */
  lookMetric?: LookMetricParams;
  /**
   * "Name everyone here" in two tiers: the usual sure picks, confirmed together in one click, and below them up to
   * `max` "maybe" picks with log-odds above `floor`, each with its own Yes. The coach clicks Yes on a right maybe
   * and passes over a wrong one, so a maybe costs a click only when it names someone.
   */
  setMaybe?: { floor: number; max: number } | null;
  /** How "Name everyone here" picks its moment (`proposeMoment` `choose`). */
  setMoment?: "busiest" | "gain";
  /** "Not them" answers the app adds on its own, as the stat log's lines (`lineRejections`) do. */
  seedRejected?: ReadonlyMap<string, ReadonlySet<number>> | null;
  /**
   * "Only these players this point": once a moment in the point has every track on the field named, the app offers
   * those names as the point's players. The coach says Yes (a click) when nobody else played the point, and every
   * track in the point is then offered only them.
   */
  pointPlayers?: boolean;
  /**
   * "Name everyone here" sets its own bar on each film from the coach's answers to its picks: up `step` when fewer
   * than half the picks just above the bar were right, down `step` (not below `floor`) when nearly all were.
   */
  setCalibrate?: { step: number; floor: number } | null;
  /**
   * "Yes to all" for the point's suggestions: every single-name suggestion on an unnamed track in the point is
   * listed at once; the coach unticks each wrong one (a click and a "Not them") and confirms the rest with one
   * click, instead of a click per suggestion. Picks on tracks the coach never named follow `unknownPicks`.
   */
  suggestBatch?: boolean;
  /**
   * A wrong pick in "Name everyone here" changed to the right player in its row's list (two clicks: open, choose)
   * instead of turned down (one), so it is named with the set; as the app's set lets the coach do.
   */
  setFix?: boolean;
  /**
   * Tracks whose first and last looks are more than this many times the links' end-look bound apart
   * (`endLookMaxDistance`) probably end on someone else: "Name everyone here" and "Yes to all" leave them out, so
   * a name given in bulk is not carried onto another player. They can still be named one at a time.
   */
  driftGuard?: number | null;
  /**
   * Each point keeps up to `clicks` for a review of its named tracks whose look changes most from start to end
   * (beyond `bar` times the look a track may drift): "Looks right" is a click, and ending the name where the box
   * left the player is two (find the moment, then "from here on").
   */
  driftReview?: { clicks: number; bar: number } | null;
  /**
   * The tracker's likely swaps (`swap_checks`): a name given to a track ends at the first one on it, where the
   * tracker probably carried the box onto someone else, instead of running to the end of the track.
   */
  swapStops?: readonly SwapCheck[] | null;
}

export { lookGroups } from "./meet";

export interface CheckScore {
  points: number;
  /** The same scores on the coach's names on the field only (tracks not in `offField`), when it is known. */
  onField: { truthSec: number; rightSec: number; namedSec: number; wrongSec: number } | null;
  truthSec: number;
  rightSec: number;
  namedSec: number;
  wrongSec: number;
  clicks: number;
  /** Clicks by what they were spent on. */
  suggestClicks: number;
  setClicks: number;
  handClicks: number;
  findClicks: number;
  throws: { thrower: Tally; receiver: Tally; picked: Tally };
  /** Player-seconds named right in each point (by `shotIndex`), to see which points a change moves. */
  byPoint: { shot: number; truthSec: number; rightSec: number }[];
}

export interface Tally {
  right: number;
  of: number;
}

const HAND_CLICKS = 2;

/** The shot (point) a time falls in: how many scene cuts come at or before it. */
export function shotIndex(sceneCuts: readonly number[], t: number): number {
  let i = 0;
  for (const c of sceneCuts) if (c <= t) i++;
  return i;
}

/** The players named in each point (by `shotIndex` of a name's start): the most a coach's lines could say. */
export function linesFromNames(labels: readonly TrackLabel[], sceneCuts: readonly number[]): Map<number, Set<string>> {
  const out = new Map<number, Set<string>>();
  for (const l of labels) {
    const s = shotIndex(sceneCuts, l.startT);
    out.set(s, (out.get(s) ?? new Set()).add(l.playerId));
  }
  return out;
}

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
 * Name the film as the simulated coach would, within the click budget (`budget` a point on average). Without
 * `find`, each point gets its own `budget` clicks, in film order. With `find`, the coach first spends up to
 * `seedPerPoint` clicks in each point, then works "Find all" for each named player (open the list: a click;
 * "Yes to here" on the last right row before the first wrong one: a click; or "Not them" on a wrong first
 * row: a click), round after round, then spends what is left point by point. Returns the names given (each a
 * whole track) and the clicks spent.
 */
export function simulateNaming(
  tracks: readonly TrackEnds[],
  truthLabels: readonly TrackLabel[],
  sceneCuts: readonly number[],
  aspect: number,
  params: LinkParams = DEFAULT_LINKS,
  { budget, setMinLogOdds, hidden = new Set(), find = null, roster = [], numberLogOdds = null, order = "suggest-first", offField = new Set(), setsSkipOffField = true, opponentTracks = [], handPick = "longest", setMaxPicks, present = null, lines = null, seedRejected = null, setMargin = null, meetTeam = null, unknownPicks = "wrong", lookMetric = DEFAULT_LOOK_METRIC, setMoment = "busiest", setMaybe = null, pointPlayers = false, setCalibrate = null, swapStops = null, suggestBatch = false, setFix = false, driftGuard = null, driftReview = null }: CheckOptions,
) {
  const visible = tracks.filter((t) => !hidden.has(t.trackId));
  // What the opponent guess reads: every track not hidden as "Not a player", the other team's included.
  const theirs = new Set(opponentTracks);
  const guessTracks = tracks.filter((t) => !hidden.has(t.trackId) || theirs.has(t.trackId));
  const numbered = roster.filter((p) => p.number && (!present || present.has(p.id)));
  const ourPlayers = new Set(roster.map((p) => p.id));
  const momentNumbers: MomentNumbers | null =
    numberLogOdds !== null && numbered.length
      ? { byPlayer: new Map(numbered.map((p) => [p.id, p.number!])), roster: new Set(numbered.map((p) => p.number!)), logOdds: numberLogOdds }
      : null;
  const truthBy = groupByTrack(truthLabels);
  // A track is the coach's when they named it where it starts (the name a glance at the box gives).
  const truth = new Map<number, string>();
  for (const t of visible) {
    const p = playerAt(truthBy, t.trackId, t.firstT);
    if (p) truth.set(t.trackId, p);
  }
  const drifting = new Set<number>();
  if (driftGuard !== null)
    for (const t of visible) {
      const d = lookDistance(t.firstLook, t.lastLook);
      if (d !== null && d > driftGuard * params.endLookMaxDistance) drifting.add(t.trackId);
    }
  const cuts = [...sceneCuts].sort((a, b) => a - b);
  const shotOf = (t: number) => shotIndex(cuts, t);
  const byShot = new Map<number, TrackEnds[]>();
  for (const t of visible) {
    const s = shotOf(t.firstT);
    byShot.set(s, [...(byShot.get(s) ?? []), t]);
  }
  const shots = [...byShot.keys()].sort((a, b) => a - b).filter((s) => byShot.get(s)!.some((t) => truth.has(t.trackId)));
  const points = shots.length;
  const filmBudget = budget * points;

  const given: TrackLabel[] = [];
  const named = new Set<number>();
  const rejected = new Map<string, Set<number>>();
  // Tracks left for later or turned down in a set: the panel skips them for the rest of the sitting.
  const later = new Set<number>();
  // Tracks skipped in "Name players" (`handPick` "queue"), which keeps its own list.
  const queueSkipped = new Set<number>();
  const reject = (playerId: string, trackId: number) => rejected.set(playerId, (rejected.get(playerId) ?? new Set()).add(trackId));
  // Players who were not there (or not on the field that point) are never offered: a "Not them" on every
  // track, which every candidate list already honours, costing no clicks.
  if (present || lines) {
    const everyone = new Set([...roster.map((p) => p.id), ...truthLabels.map((l) => l.playerId)]);
    for (const t of visible) {
      const line = lines?.get(shotOf(t.firstT));
      for (const p of everyone) if ((present && !present.has(p)) || (lines && !line?.has(p))) reject(p, t.trackId);
    }
  }
  for (const [p, ts] of seedRejected ?? []) for (const t of ts) reject(p, t);
  const clicks = { suggest: 0, set: 0, hand: 0, find: 0, line: 0, review: 0 };
  // Who the coach knows played each point: what decides a Yes to "Only these players this point".
  const coachLines = pointPlayers ? linesFromNames(truthLabels, cuts) : null;
  const everyone = [...new Set([...roster.map((p) => p.id), ...truthLabels.map((l) => l.playerId)])];
  const lineOffered = new Map<number, Set<string>>();
  let bar = setMinLogOdds;
  const answered: { logOdds: number; right: boolean }[] = [];
  const recalibrate = () => {
    if (!setCalibrate || bar === null) return;
    const near = answered.filter((a) => a.logOdds >= bar! && a.logOdds < bar! + 2 * setCalibrate.step).slice(-8);
    if (near.length < 4) return;
    const rate = near.filter((a) => a.right).length / near.length;
    if (rate < 0.5) bar += setCalibrate.step;
    else if (rate >= 0.85) bar = Math.max(setCalibrate.floor, bar - setCalibrate.step);
  };
  const spentAll = () => clicks.suggest + clicks.set + clicks.hand + clicks.find + clicks.line + clicks.review;
  const stopAt = new Map<number, number>();
  for (const c of swapStops ?? [])
    for (const id of [c.a, c.b]) stopAt.set(id, Math.min(stopAt.get(id) ?? Infinity, c.start_t));
  const reviewed = new Set<number>();
  // The track named last: "Name players" puts its continuations first.
  let lastNamed: number | undefined;
  const name = (t: TrackEnds, playerId: string) => {
    lastNamed = t.trackId;
    const stop = stopAt.get(t.trackId);
    const endT = stop !== undefined && stop > t.firstT ? Math.min(stop, t.lastT) : t.lastT;
    given.push({ id: `g${t.trackId}`, trackId: t.trackId, playerId, startT: t.firstT, endT });
    named.add(t.trackId);
  };

  /** Name in one point with at most `limit` clicks (and what the film has left). */
  const pointPass = (shot: number, limit: number) => {
    const inShot = byShot.get(shot)!;
    const todo = new Set(inShot.filter((t) => truth.has(t.trackId) && !named.has(t.trackId)).map((t) => t.trackId));
    if (todo.size === 0) return;
    const before = spentAll();
    const left = () => Math.min(limit - (spentAll() - before), filmBudget - spentAll());
    if (left() <= 0) return;
    // Looks from every point named so far, and this one.
    const seen = visible.filter((t) => named.has(t.trackId) || shotOf(t.firstT) === shot);
    const learned = learnLooks(seen, given, cuts, params, lookMetric);
    const byId = new Map(learned.tracks.map((t) => [t.trackId, t]));
    const pool = learned.tracks;

    /** Answer every suggestion on the coach's tracks; how many were right. */
    const suggest = () => {
      let right = 0;
      const suggestions = suggestLabels(pool, given, cuts, aspect, learned.params, rejected);
      for (const id of [...todo].sort((x, y) => x - y)) {
        const s = suggestions.get(id);
        if (!s || left() <= 0) continue;
        clicks.suggest++;
        const want = truth.get(id)!;
        if (s.playerId === want || s.alternative?.playerId === want) {
          name(byId.get(id)!, want);
          todo.delete(id);
          right++;
        } else {
          reject(s.playerId, id);
          if (s.alternative) reject(s.alternative.playerId, id);
        }
      }
      return right;
    };
    /** "Name everyone here" at the busiest moment of everyone unnamed in the point; whether it named anyone. */
    const set = () => {
      if (bar === null) return false;
      const setMinLogOdds = bar;
      const ctx = linkContext(pool, given, cuts, aspect, learned.params, rejected);
      const { here, picks: all } = proposeMoment({
        tracks: pool,
        allTracks: guessTracks,
        named: given,
        ourPlayers,
        opponentTracks,
        playerLooks: ctx.playerLooks,
        playerTeams: ctx.playerTeams,
        rejected,
        params: learned.params,
        skip: drifting.size ? new Set([...later, ...drifting]) : later,
        offField: setsSkipOffField ? offField : undefined,
        from: shot === 0 ? -Infinity : cuts[shot - 1]!,
        to: shot < cuts.length ? cuts[shot]! : Infinity,
        numbers: momentNumbers,
        minLogOdds: setMaybe ? Math.min(setMaybe.floor, setMinLogOdds) : setMinLogOdds,
        margin: setMargin,
        choose: setMoment,
        maxPicks: setMaybe ? null : setMaxPicks,
      });
      if (here.length < 2) return false;
      const ranked = setMaybe ? [...all].sort((a, b) => b.logOdds - a.logOdds) : all;
      const sureAll = setMaybe ? ranked.filter((p) => p.logOdds > setMinLogOdds) : ranked;
      const picks = setMaybe && setMaxPicks !== null ? sureAll.slice(0, setMaxPicks) : sureAll;
      const maybes = setMaybe ? ranked.filter((p) => !picks.includes(p)).slice(0, setMaybe.max) : [];
      const rightPicks = picks.filter((p) => truth.get(p.trackId) === p.playerId);
      const rightMaybes = maybes.filter((p) => truth.get(p.trackId) === p.playerId);
      const unknown = unknownPicks === "skip" ? picks.filter((p) => !truth.has(p.trackId)) : [];
      const fixes = setFix ? fixable(picks, byId) : new Map<number, string>();
      const cost = picks.length ? picks.length - rightPicks.length - unknown.length + fixes.size + 1 : 0;
      if (rightPicks.length + rightMaybes.length + fixes.size === 0 || cost + (rightMaybes.length ? 1 : 0) > left()) return false;
      clicks.set += cost;
      for (const p of picks) if (unknownPicks === "wrong" || truth.has(p.trackId)) answered.push({ logOdds: p.logOdds, right: truth.get(p.trackId) === p.playerId });
      recalibrate();
      for (const p of rightMaybes) {
        if (left() <= 0) break;
        clicks.set++;
        name(byId.get(p.trackId)!, p.playerId);
        todo.delete(p.trackId);
      }
      const picked = new Set([...picks, ...maybes].map((p) => p.trackId));
      for (const p of picks) {
        if (unknownPicks === "skip" && !truth.has(p.trackId)) {
          later.add(p.trackId);
          continue;
        }
        if (truth.get(p.trackId) === p.playerId) {
          name(byId.get(p.trackId)!, p.playerId);
          todo.delete(p.trackId);
        } else if (fixes.has(p.trackId)) {
          reject(p.playerId, p.trackId);
          name(byId.get(p.trackId)!, fixes.get(p.trackId)!);
          todo.delete(p.trackId);
        } else {
          // Turned down: "Not them", and left unnamed for the rest of the sitting, as the panel does.
          reject(p.playerId, p.trackId);
          later.add(p.trackId);
        }
      }
      // Rows with no proposal stay "Leave for later" and cost nothing.
      for (const t of here) if (!picked.has(t.trackId)) later.add(t.trackId);
      return true;
    };
    /**
     * Wrong picks on the coach's tracks that the coach can change to the right player: not a player the set
     * already gives someone, and not one named elsewhere while the track is on screen (the app refuses both).
     */
    const fixable = (picks: readonly { trackId: number; playerId: string }[], byId: ReadonlyMap<number, TrackEnds>) => {
      const out = new Map<number, string>();
      const taken = new Set(picks.filter((p) => truth.get(p.trackId) === p.playerId).map((p) => p.playerId));
      for (const p of picks) {
        const want = truth.get(p.trackId);
        if (!want || want === p.playerId || taken.has(want)) continue;
        const t = byId.get(p.trackId)!;
        if (given.some((g) => g.playerId === want && g.startT < t.lastT && t.firstT < g.endT)) continue;
        taken.add(want);
        out.set(p.trackId, want);
      }
      return out;
    };

    /** "Yes to all" of the point's single-name suggestions; how many it named. */
    const suggestAll = () => {
      const suggestions = suggestLabels(pool, given, cuts, aspect, learned.params, rejected);
      const listed = inShot.filter((t) => {
        const s = suggestions.get(t.trackId);
        return s && !s.alternative && !named.has(t.trackId) && !later.has(t.trackId) && !offField.has(t.trackId) && !drifting.has(t.trackId);
      });
      const right = listed.filter((t) => truth.get(t.trackId) === suggestions.get(t.trackId)!.playerId);
      const unknown = unknownPicks === "skip" ? listed.filter((t) => !truth.has(t.trackId)) : [];
      const cost = listed.length - right.length - unknown.length + 1;
      if (right.length === 0 || cost > left()) return 0;
      clicks.suggest += cost;
      for (const t of listed) {
        const s = suggestions.get(t.trackId)!;
        if (truth.get(t.trackId) === s.playerId) {
          name(byId.get(t.trackId)!, s.playerId);
          todo.delete(t.trackId);
        } else if (unknownPicks === "skip" && !truth.has(t.trackId)) {
          later.add(t.trackId);
        } else {
          reject(s.playerId, t.trackId);
        }
      }
      return right.length;
    };

    /** "Name players" kept to the point (`handPick` "queue"): items in the app's order until one is named. */
    const fromQueue = () => {
      const ours = new Set(given.filter((g) => ourPlayers.has(g.playerId)).map((g) => g.trackId));
      const opponent = opponentScores(guessTracks, ours, new Set(opponentTracks));
      while (left() > 0) {
        const open = pool.filter((t) => shotOf(t.firstT) === shot && !named.has(t.trackId) && t.lastT - t.firstT >= MIN_UNNAMED_SEC);
        const suggestions = suggestLabels(pool, given, cuts, aspect, learned.params, rejected);
        const queueOf = (brought?: Map<number, number>) =>
          namingQueue({ tracks: open, labels: given, notToName: new Set(opponentTracks), suggestions, after: lastNamed, skip: queueSkipped, opponentScore: opponent, brought });
        const first = queueOf();
        const shortIds = new Set(
          first.items
            .filter((i) => i.kind === "name" && !i.follows && !i.likelyOpponent)
            .slice(0, GAIN_SHORTLIST)
            .map((i) => i.trackId),
        );
        const gains = namingGains(
          open.filter((t) => shortIds.has(t.trackId)),
          { pool, labels: given, sceneCuts: cuts, aspect, params: learned.params, rejected, current: suggestions },
        );
        const item = queueOf(new Map(gains.map((g) => [g.trackId, g.brought]))).items.find((i) => i.kind === "name");
        if (!item || item.kind !== "name") return false;
        const want = truth.get(item.trackId);
        if (!want) {
          clicks.hand += 1;
          queueSkipped.add(item.trackId);
          continue;
        }
        const ctx = linkContext(pool, given, cuts, aspect, learned.params, rejected);
        const offered = [item.suggestion?.playerId, item.suggestion?.alternative?.playerId, ...shortlist(ctx, byId.get(item.trackId)!)];
        const keys = [...new Set(offered.filter((p): p is string => !!p))].slice(0, 3);
        const cost = keys.includes(want) ? 1 : 2;
        if (cost > left()) return false;
        clicks.hand += cost;
        name(byId.get(item.trackId)!, want);
        todo.delete(item.trackId);
        return true;
      }
      return false;
    };

    /** By hand: the coach's longest unnamed track in the point, or the one worth the most (`handPick`). */
    const hand = () => {
      if (handPick === "queue") return fromQueue();
      if (left() < HAND_CLICKS) return false;
      const open = [...todo].map((id) => byId.get(id)!);
      const t =
        handPick === "gain"
          ? byId.get(namingGains(open, { pool, labels: given, sceneCuts: cuts, aspect, params: learned.params, rejected })[0]!.trackId)!
          : open.reduce((x, y) => (y.lastT - y.firstT > x.lastT - x.firstT ? y : x));
      clicks.hand += HAND_CLICKS;
      name(t, truth.get(t.trackId)!);
      todo.delete(t.trackId);
      return true;
    };

    /** Offer "Only these players this point" at the first moment with the whole field named. */
    const onlyThese = () => {
      if (!coachLines || lineOffered.has(shot) || left() <= 0) return;
      const field = inShot.filter((t) => !offField.has(t.trackId));
      const times = [...new Set(field.flatMap((t) => [t.firstT, t.lastT]))].sort((a, b) => a - b);
      for (const at of times) {
        const alive = field.filter((t) => t.firstT <= at && at <= t.lastT);
        if (alive.length < 2 || !alive.every((t) => named.has(t.trackId))) continue;
        const names = new Set(given.filter((g) => alive.some((t) => t.trackId === g.trackId)).map((g) => g.playerId));
        lineOffered.set(shot, names);
        const played = coachLines.get(shot) ?? new Set<string>();
        if (![...played].every((p) => names.has(p))) return;
        clicks.line++;
        for (const t of inShot) for (const p of everyone) if (!names.has(p)) reject(p, t.trackId);
        return;
      }
    };

    let reviews = 0;
    while (todo.size > 0 && left() > 0) {
      if (driftReview && reviews < driftReview.clicks && review(left)) {
        reviews++;
        continue;
      }
      onlyThese();
      if (todo.size === 0 || left() <= 0) break;
      if (order === "set-first") {
        if (set()) continue;
        if (suggestBatch && suggestAll() > 0) continue;
        if (suggest() > 0) continue;
      } else {
        if (suggestBatch && suggestAll() > 0) continue;
        if (suggest() > 0) continue;
        if (todo.size === 0 || left() <= 0) continue;
        if (set()) continue;
      }
      if (todo.size === 0 || left() <= 0) continue;
      if (!hand()) break;
    }
  };

  /** The coach checks the named track that drifts most, and ends its name where the box stops being that player. */
  const review = (left: () => number) => {
    const here = new Map(visible.map((t) => [t.trackId, t]));
    const drift = (g: TrackLabel) => {
      const t = here.get(g.trackId);
      return t ? lookDistance(t.firstLook, t.lastLook) : null;
    };
    const queue = given
      .filter((g) => !reviewed.has(g.trackId) && (drift(g) ?? 0) > driftReview!.bar * params.endLookMaxDistance)
      .sort((a, b) => drift(b)! - drift(a)!);
    const g = queue[0];
    if (!g || left() < 2) return false;
    const end = rightUntil(g);
    if (end >= g.endT - 0.5) {
      clicks.review++;
    } else {
      clicks.review += 2;
      g.endT = end;
    }
    reviewed.add(g.trackId);
    return true;
  };
  /** How long the coach's names keep the same player on this track from where the name starts. */
  const rightUntil = (g: TrackLabel) => {
    let end = g.startT;
    for (const l of [...(truthBy.get(g.trackId) ?? [])].sort((a, b) => a.startT - b.startT)) {
      if (l.endT <= end) continue;
      if (l.startT > end + 0.05 || l.playerId !== g.playerId) break;
      end = l.endT;
    }
    return Math.min(end, g.endT);
  };

  /** "Find all" for every named player, round after round, until a round names nothing. */
  const findPass = (rounds: number) => {
    const done = new Set<string>();
    for (let round = 0; round < rounds; round++) {
      let gained = 0;
      const numbered = roster.filter((p) => p.number && (!present || present.has(p.id))).map((p) => p.id);
      const players = [...new Set([...given.map((g) => g.playerId), ...numbered])].filter((p) => !done.has(p));
      for (const player of players) {
        if (filmBudget - spentAll() < 2) return;
        const learned = learnLooks(visible, given, cuts, params, lookMetric);
        const numbers = roster.length ? findNumbers(roster, player) : null;
        const rows = findPlayer(player, learned.tracks, given, cuts, aspect, rejected, learned.params, DEFAULT_FIND, numbers).candidates.filter(
          (c) => c.likely && c.conflictsWith === null,
        );
        if (rows.length === 0) {
          done.add(player);
          continue;
        }
        let k = 0;
        while (k < rows.length && truth.get(rows[k]!.trackId) === player) k++;
        clicks.find += 2;
        if (k > 0) {
          const byId = new Map(learned.tracks.map((t) => [t.trackId, t]));
          for (const row of rows.slice(0, k)) name(byId.get(row.trackId)!, player);
          gained += k;
        } else {
          reject(player, rows[0]!.trackId);
        }
      }
      if (gained === 0) return;
    }
  };

  if (meetTeam) {
    const pool = visible.filter((t) => t.look && t.lastT - t.firstT >= MEET_MIN_SEC && !offField.has(t.trackId));
    for (const shown of lookGroups(pool, meetTeam.groups, meetTeam.shown)) {
      if (filmBudget - spentAll() < HAND_CLICKS) break;
      const votes = new Map<string, number>();
      for (const t of shown) {
        const p = truth.get(t.trackId);
        if (p) votes.set(p, (votes.get(p) ?? 0) + 1);
      }
      const [player, n] = [...votes].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
      if (!player || n < shown.length / 2) {
        clicks.hand += 1;
        continue;
      }
      const wrong = shown.filter((t) => truth.get(t.trackId) !== player);
      if (filmBudget - spentAll() < HAND_CLICKS + wrong.length) break;
      clicks.hand += HAND_CLICKS + wrong.length;
      for (const t of wrong) reject(player, t.trackId);
      for (const t of shown) if (truth.get(t.trackId) === player && !named.has(t.trackId)) name(t, player);
    }
  }
  if (find) {
    for (const shot of shots) pointPass(shot, find.seedPerPoint);
    findPass(find.rounds);
    for (const shot of shots) pointPass(shot, Infinity);
  } else {
    for (const shot of shots) pointPass(shot, budget);
  }
  return { given, points, suggestClicks: clicks.suggest, setClicks: clicks.set, handClicks: clicks.hand + clicks.line, findClicks: clicks.find };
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
  const clicks = sim.suggestClicks + sim.setClicks + sim.handClicks + sim.findClicks;
  const off = options.offField;
  return {
    points: sim.points,
    onField: off?.size
      ? scoreTime(
          truth.filter((l) => !off.has(l.trackId)),
          sim.given.filter((g) => !off.has(g.trackId)),
        )
      : null,
    ...scoreTime(truth, sim.given),
    clicks,
    suggestClicks: sim.suggestClicks,
    setClicks: sim.setClicks,
    handClicks: sim.handClicks,
    findClicks: sim.findClicks,
    throws: scoreThrows(throws, sim.given),
    byPoint: scoreByPoint(truth, sim.given, sceneCuts),
  };
}

/** `scoreTime` point by point, each name counted in the point its track starts in. */
function scoreByPoint(truth: readonly TrackLabel[], given: readonly TrackLabel[], sceneCuts: readonly number[]) {
  const cuts = [...sceneCuts].sort((a, b) => a - b);
  const starts = new Map<number, number>();
  for (const l of [...truth, ...given]) starts.set(l.trackId, Math.min(starts.get(l.trackId) ?? Infinity, l.startT));
  const shotOfTrack = (trackId: number) => shotIndex(cuts, starts.get(trackId)!);
  const shots = [...new Set(truth.map((l) => shotOfTrack(l.trackId)))].sort((a, b) => a - b);
  return shots.map((shot) => {
    const { truthSec, rightSec } = scoreTime(
      truth.filter((l) => shotOfTrack(l.trackId) === shot),
      given.filter((g) => shotOfTrack(g.trackId) === shot),
    );
    return { shot, truthSec, rightSec };
  });
}
