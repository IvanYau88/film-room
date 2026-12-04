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
 * Proposals below this log-odds are not made. -1 was the fewest clicks on 8 named practices
 * (`replay-export.ts`); 0 is fewer on the 11-9 and 11-11 practices (727 clicks against 749, 211 wrong
 * proposals against 262) and on the BBQ game film (`naming-check.ts`: 45% named at 5 clicks a point against 39%).
 */
export const MOMENT_MIN_LOG_ODDS = 0;

/**
 * How sure a track saying a player's roster number makes the set of them, in log-odds (`naming-check.ts` on
 * the BBQ film: 4 and 2 gave the same names).
 */
export const NUMBER_LOG_ODDS = 4;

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
  const at = busiestMoment(
    open.map((t) => [t.firstT, t.lastT] as const),
    -Infinity,
    Infinity,
  );
  if (!at) return { at: null, open, here: [], picks: [] };
  const here = open.filter((t) => t.firstT <= at.t && at.t <= t.lastT);
  const looks = new Map([...input.playerLooks].filter(([p]) => ourPlayers.has(p)));
  const picks = solveMoment(here, [...named], looks, input.playerTeams, {
    params: input.params,
    rejected: input.rejected,
    minLogOdds: input.minLogOdds ?? MOMENT_MIN_LOG_ODDS,
    numbers: input.numbers,
  });
  return { at: at.t, open, here, picks };
}
