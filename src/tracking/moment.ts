/**
 * "Name everyone here" (README "Name players"): which unnamed people the set covers, and the name proposed for
 * each. The moment route and the naming check (`check.ts`) both call this, so the check measures what the app
 * offers.
 */
import type { TrackEnds, TrackLabel } from "./labels";
import type { LinkParams } from "./links";
import { opponentScores, VERY_LIKELY } from "./opponent-guess";
import { busiestMoment } from "./progress";
import { MIN_UNNAMED_SEC } from "./queue";
import { solveMoment, type MomentNumbers, type MomentPick } from "./solver";

/**
 * Proposals at or below this log-odds are not made. 0 was the fewest clicks on the 11-9 and 11-11 practices with
 * the older looks; with the CLIP looks, 5 with at most `MOMENT_MAX_PICKS` a set names more of the main team at
 * 5 clicks a point (`naming-check.ts`: 30.0% against 24.9% on 10-21, 31.5% against 29.7% over the 8 named
 * practices, wrong names no higher): a set the coach confirms in one click is worth more than one that names
 * more people but needs a "Not them" for each wrong one.
 */
export const MOMENT_MIN_LOG_ODDS = 5;

/** Most names one set proposes: the surest, then the longest tracks (`naming-check.ts`, with the threshold above). */
export const MOMENT_MAX_PICKS = 4;

/**
 * How sure a track saying a player's roster number makes the set of them, in log-odds: just above
 * `MOMENT_MIN_LOG_ODDS`, so a number read alone still names its player (`naming-check.ts` on the BBQ game film,
 * with its number reads: 52.5% named at 5 clicks a point, against 42.8% with the 4 it was while the threshold
 * was 0, and 52.0% before both changed; 6 gave 51.8%).
 */
export const NUMBER_LOG_ODDS = 5.5;

/** Moments a "gain" choice tries in a point: the starts of unnamed tracks, evenly thinned to this many. */
const GAIN_MOMENTS = 24;

export interface MomentInput {
  /** The run's tracks the coach can name (hidden ones left out), with looks as the link model learned them. */
  tracks: readonly TrackEnds[];
  /** Every non-hidden track, for the opponent guess. */
  allTracks: readonly TrackEnds[];
  /** Names on visible tracks. */
  named: readonly TrackLabel[];
  /** Our team's players (never the opponents). */
  ourPlayers: ReadonlySet<string>;
  /** Tracks marked as the other team. */
  opponentTracks: readonly number[];
  playerLooks: ReadonlyMap<string, number[]>;
  playerTeams: ReadonlyMap<string, "A" | "B">;
  rejected: ReadonlyMap<string, ReadonlySet<number>>;
  params: LinkParams;
  /** Tracks the coach passed over in this sitting. */
  skip?: ReadonlySet<number>;
  /** Tracks off the field (the bench, the sideline; `offFieldTracks`): never in a set. */
  offField?: ReadonlySet<number>;
  /** Only tracks starting in [from, to) (one point), when given. */
  from?: number;
  to?: number;
  numbers?: MomentNumbers | null;
  minLogOdds?: number;
  /** Offer a look only when the next player is this many times farther (`solveMoment`), in place of `minLogOdds`. */
  margin?: number | null;
  /** Most picks one set offers (the surest, longest first): `MOMENT_MAX_PICKS` when not given, null for all. */
  maxPicks?: number | null;
  /**
   * The coach's own moment (file time), e.g. a roll call or a huddle they paused on, instead of the busiest one.
   * Nobody to name there gives `at: null`, like an empty film.
   */
  atT?: number;
  /**
   * How the moment is chosen when the coach did not pick one: "busiest" (the most unnamed people on screen, the
   * app's), or "gain" (the moment whose set names the most unnamed seconds, each pick's track length weighed by
   * its odds; IMPOSSIBLE.md, tried 2026-12-07 and again in the fair retest).
   */
  choose?: "busiest" | "gain";
}

export interface MomentProposal {
  /** File time of the moment, null when nobody is left to name. */
  at: number | null;
  /** Unnamed people worth naming, film-wide (or in the point). */
  open: TrackEnds[];
  /** Those on screen at the moment. */
  here: TrackEnds[];
  picks: MomentPick[];
}

export function proposeMoment(input: MomentInput): MomentProposal {
  const { tracks, named, ourPlayers, skip = new Set(), offField = new Set(), from = -Infinity, to = Infinity } = input;
  // The other team is never offered: tracks marked or named as theirs, and ones the guess is very sure of.
  const theirs = new Set(input.opponentTracks);
  for (const l of named) if (!ourPlayers.has(l.playerId)) theirs.add(l.trackId);
  const ours = new Set(named.filter((l) => ourPlayers.has(l.playerId) && !theirs.has(l.trackId)).map((l) => l.trackId));
  const opponent = opponentScores(input.allTracks, ours, theirs);
  const labelled = new Set(named.map((l) => l.trackId));
  const open = tracks.filter(
    (t) =>
      !theirs.has(t.trackId) &&
      !labelled.has(t.trackId) &&
      !skip.has(t.trackId) &&
      !offField.has(t.trackId) &&
      t.firstT >= from &&
      t.firstT < to &&
      (opponent.get(t.trackId) ?? 0) < VERY_LIKELY &&
      t.lastT - t.firstT >= MIN_UNNAMED_SEC,
  );
  const at =
    input.atT !== undefined
      ? open.some((t) => t.firstT <= input.atT! && input.atT! <= t.lastT)
        ? { t: input.atT }
        : null
      : busiestMoment(
          open.map((t) => [t.firstT, t.lastT] as const),
          -Infinity,
          Infinity,
        );
  if (!at) return { at: null, open, here: [], picks: [] };
  const looks = new Map([...input.playerLooks].filter(([p]) => ourPlayers.has(p)));
  const solveAt = (t: number) => {
    const here = open.filter((o) => o.firstT <= t && t <= o.lastT);
    const picks = solveMoment(here, [...named], looks, input.playerTeams, {
      params: input.params,
      rejected: input.rejected,
      minLogOdds: input.minLogOdds ?? MOMENT_MIN_LOG_ODDS,
      numbers: input.numbers,
      margin: input.margin ?? null,
    });
    return { t, here, picks };
  };
  let best = solveAt(at.t);
  if (input.choose === "gain" && input.atT === undefined) {
    const len = new Map(open.map((o) => [o.trackId, o.lastT - o.firstT]));
    const worth = (s: ReturnType<typeof solveAt>) => s.picks.reduce((sum, p) => sum + (len.get(p.trackId) ?? 0) / (1 + Math.exp(-p.logOdds)), 0);
    const starts = [...new Set(open.map((o) => o.firstT))].sort((a, b) => a - b);
    const step = Math.max(1, Math.ceil(starts.length / GAIN_MOMENTS));
    for (let i = 0; i < starts.length; i += step) {
      const s = solveAt(starts[i]!);
      if (worth(s) > worth(best)) best = s;
    }
  }
  const { here, picks } = best;
  const maxPicks = input.maxPicks === undefined ? MOMENT_MAX_PICKS : input.maxPicks;
  if (maxPicks !== null && picks.length > maxPicks) {
    const len = new Map(here.map((o) => [o.trackId, o.lastT - o.firstT]));
    picks.sort((a, b) => b.logOdds - a.logOdds || (len.get(b.trackId) ?? 0) - (len.get(a.trackId) ?? 0));
    picks.length = maxPicks;
  }
  return { at: best.t, open, here, picks };
}
