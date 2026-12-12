/**
 * The point solver: name everyone unnamed at one moment as a set. At the moment with the most unnamed players,
 * each one on screen is matched to a different named player by how alike they look (a player is in one place
 * at a time), so the coach confirms the whole set with one click and corrects only the wrong ones.
 *
 * Measured with `scripts/replay-export.ts` on 8 named practices (1,751 named tracks; the coach's own names as
 * the answer key, looks learned only from names given earlier in the replay): 1.59 clicks a track with the
 * link model alone, 1.21 with sets at even odds or better (e^-1). 60% of named tracks are a player's first in
 * their shot, where nothing in the shot leads to them; a solver that only chains tracks within a shot (each
 * end to the start that most likely continues it, for the whole shot at once) was tried and made no difference,
 * since the link model already catches most breaks inside a shot.
 */
import type { TrackEnds, TrackLabel } from "./labels";
import { DEFAULT_LINKS, lookDistance, lookLogRatio, type LinkParams } from "./links";
import { rosterNumber, type NumberRules } from "./numbers";

/** Jersey numbers for a set: each player's own, every number on the team, and how sure a read is. */
export interface MomentNumbers {
  byPlayer: ReadonlyMap<string, string>;
  roster: ReadonlySet<string>;
  /** Log-odds a track saying a player's number adds for them. */
  logOdds: number;
  rules?: NumberRules;
}

export interface SolverParams {
  /** How often the tracker's team read agrees for one player (0.5 ignores it, the measured best). */
  teamAgree: number;
}

export const DEFAULT_SOLVER: SolverParams = { teamAgree: 0.5 };

/**
 * Maximum-weight assignment of rows to columns (each to at most one), weights in `w[i][j]` with -Infinity
 * for "not allowed". Only positive weights are worth taking. Returns the column of each row, or -1.
 * Hungarian algorithm on the square cost matrix (cost = -weight, 0 for no link).
 */
export function assign(w: number[][], cols: number): number[] {
  const rows = w.length;
  const n = Math.max(rows, cols);
  if (n === 0) return [];
  // cost[i][j] for i, j in 1..n; leaving a row or column unmatched (or a bad pair) costs 0.
  const cost = (i: number, j: number) => {
    const v = i <= rows && j <= cols ? w[i - 1]![j - 1]! : -Infinity;
    return v > 0 ? -v : 0;
  };
  const u = new Float64Array(n + 1);
  const v = new Float64Array(n + 1);
  const p = new Int32Array(n + 1);
  const way = new Int32Array(n + 1);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Float64Array(n + 1).fill(Infinity);
    const used = new Uint8Array(n + 1);
    do {
      used[j0] = 1;
      const i0 = p[j0]!;
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= n; j++) {
        if (used[j]) continue;
        const cur = cost(i0, j) - u[i0]! - v[j]!;
        if (cur < minv[j]!) {
          minv[j] = cur;
          way[j] = j0;
        }
        if (minv[j]! < delta) {
          delta = minv[j]!;
          j1 = j;
        }
      }
      for (let j = 0; j <= n; j++) {
        if (used[j]) {
          u[p[j]!] = u[p[j]!]! + delta;
          v[j] = v[j]! - delta;
        } else minv[j] = minv[j]! - delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0]!;
      p[j0] = p[j1]!;
      j0 = j1;
    } while (j0);
  }
  const out = new Array<number>(rows).fill(-1);
  for (let j = 1; j <= n; j++) {
    const i = p[j]!;
    if (i >= 1 && i <= rows && j <= cols && w[i - 1]![j - 1]! > 0) out[i - 1] = j - 1;
  }
  return out;
}

export interface MomentPick {
  trackId: number;
  playerId: string;
  /** Log-odds of the look (and team) match, against someone else. */
  logOdds: number;
}

/**
 * Everyone unnamed at one moment, named together: each unnamed track on screen is matched to a different
 * named player, by how alike they look (and the tracker's team read), maximizing the total (Hungarian
 * assignment). Players named elsewhere at the time, or rejected for a track, are not candidates. A track no
 * player matches better than even odds is left out. For the coach to confirm as a set and correct.
 */
export function solveMoment(
  tracks: readonly TrackEnds[],
  labels: readonly TrackLabel[],
  playerLooks: ReadonlyMap<string, number[]>,
  playerTeams: ReadonlyMap<string, "A" | "B">,
  {
    params = DEFAULT_LINKS,
    solver = DEFAULT_SOLVER,
    rejected = new Map(),
    minLogOdds = 0,
    numbers = null,
    margin = null,
  }: {
    params?: LinkParams;
    solver?: SolverParams;
    rejected?: ReadonlyMap<string, ReadonlySet<number>>;
    minLogOdds?: number;
    /** With numbers, a track saying a player's number is them (named yet or not), and not a teammate. */
    numbers?: MomentNumbers | null;
    /**
     * Instead of `minLogOdds` for a look: offer only the closest player, and only when the next closest is this
     * many times farther away.
     */
    margin?: number | null;
  } = {},
): MomentPick[] {
  const players = [...new Set([...playerLooks.keys(), ...(numbers?.byPlayer.keys() ?? [])])];
  const said = new Map(tracks.map((t) => [t.trackId, numbers ? rosterNumber(t, numbers.roster, numbers.rules)?.number : undefined]));
  const busy = (player: string, t: TrackEnds) =>
    labels.some(
      (l) =>
        l.playerId === player &&
        l.trackId !== t.trackId &&
        l.startT < t.lastT - params.busySlackSec &&
        t.firstT + params.busySlackSec < l.endT,
    );
  const odds = tracks.map((t) =>
    players.map((p) => {
      if (rejected.get(p)?.has(t.trackId) || busy(p, t)) return -Infinity;
      const n = said.get(t.trackId);
      const own = numbers?.byPlayer.get(p);
      // A teammate's number rules the player out; their own is strong evidence, with the look or without.
      if (n && n !== own) return -Infinity;
      const d = lookDistance(t.look, playerLooks.get(p));
      if (n && n === own) return numbers!.logOdds + (d === null ? 0 : Math.max(0, lookLogRatio(d, params)));
      if (d === null) return -Infinity;
      let team = 0;
      const want = playerTeams.get(p);
      if (solver.teamAgree !== 0.5 && want && (t.team === "A" || t.team === "B")) {
        team = t.team === want ? Math.log(solver.teamAgree / 0.5) : Math.log((1 - solver.teamAgree) / 0.5);
      }
      return lookLogRatio(d, params) + team;
    }),
  );
  const clear = (i: number, j: number) => {
    if (margin === null) return true;
    const t = tracks[i]!;
    if (numbers && said.get(t.trackId)) return true;
    const ds = players.map((p, k) => (odds[i]![k] === -Infinity ? null : lookDistance(t.look, playerLooks.get(p))));
    const own = ds[j];
    if (own === null || own === undefined) return false;
    return ds.every((d, k) => k === j || d === null || d >= margin * own);
  };
  const match = assign(
    odds.map((row, i) => row.map((r, j) => (margin !== null ? (r !== -Infinity && clear(i, j) ? Math.max(r, 0) + 1 : -Infinity) : r > minLogOdds ? r - minLogOdds : -Infinity))),
    players.length,
  );
  const out: MomentPick[] = [];
  match.forEach((j, i) => {
    if (j >= 0) out.push({ trackId: tracks[i]!.trackId, playerId: players[j]!, logOdds: odds[i]![j]! });
  });
  return out;
}
