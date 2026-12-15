/**
 * The Tactics panel's rows: one for each stretch one player is known to hold the disc, with what the offence
 * looked like and the moment of the throw to draw. Pure; the route gives it a window of film.
 */
import type { FieldSpec, Vec2 } from "./field";
import type { Paths } from "./cut-timing";
import type { Team } from "./field-metrics";
import { holdsOf, pointsOf, possessionInPoint, type PossessionThrow } from "./possession";
import { clogs, MOMENT_STEP_SEC, momentsOf, options, stackAt, stackOf, unlike, type HoldStack, type Moment } from "./tactics";

/** Whose disc it is must be at least this sure: at this, every one of 48 throws checked by eye was right. */
export const SURE_ENOUGH = 0.8;

export interface TacticPlayer {
  trackId: number;
  playerId: string | null;
  at: Vec2;
}

export interface TacticRow {
  flightId: number;
  fromT: number;
  toT: number;
  /** The team with the disc. */
  team: Team;
  stack: HoldStack;
  clogs: { cutter: TacticPlayer; blocker: TacticPlayer; fromT: number; toT: number }[];
  /** At the throw: places in metres, the offence attacking toward larger x. */
  picture: {
    disc: Vec2;
    holder: TacticPlayer | null;
    offence: (TacticPlayer & { inStack: boolean })[];
    defence: Vec2[];
  };
  /** The most open receiver at the throw, and who it went to, when both were seen. */
  best: { player: TacticPlayer; openM: number; throwM: number } | null;
  thrownTo: { player: TacticPlayer; openM: number; rank: number; of: number } | null;
}

/** The heat map's cells, metres a side. */
export const HEAT_CELL_M = 4;

export interface TacticsAnswer {
  /** Share of the window with a field mapping. */
  mappedShare: number;
  field: { length: number; width: number; endzone: number };
  rows: TacticRow[];
  /** Throws left out because it was not clear whose disc it was. */
  unsure: number;
  /** Seconds the offence spent in each cell, row by row across the field, per team with the disc. */
  heat: Record<Team, number[]>;
}

export const heatSize = (field: { length: number; width: number }) => ({ cols: Math.ceil(field.length / HEAT_CELL_M), rows: Math.ceil(field.width / HEAT_CELL_M) });

export function readTactics(input: {
  throws: readonly PossessionThrow[];
  /** Scene cuts and the coach's goals: a new point starts after each. */
  breaks: readonly number[];
  paths: Paths;
  teams: ReadonlyMap<number, Team | null>;
  field: FieldSpec;
  nameAt: (trackId: number, t: number) => string | null;
}): Omit<TacticsAnswer, "mappedShare"> {
  const { throws, breaks, paths, teams, field, nameAt } = input;
  const size = heatSize(field);
  const heat: Record<Team, number[]> = { A: Array(size.cols * size.rows).fill(0), B: Array(size.cols * size.rows).fill(0) };
  const byFlight = new Map(throws.map((t) => [t.flightId, t]));
  const rows: TacticRow[] = [];
  let unsure = 0;
  for (const point of pointsOf(throws, breaks)) {
    const calls = new Map(possessionInPoint(point).map((c) => [c.flightId, c]));
    for (const hold of holdsOf(point, calls)) {
      if (hold.sure < SURE_ENOUGH) {
        unsure++;
        continue;
      }
      const moments = momentsOf(hold, paths, teams, field);
      const last = moments.at(-1);
      if (!last) continue;
      for (const m of moments) {
        for (const o of m.offence) {
          const c = Math.floor(o.at[0] / HEAT_CELL_M);
          const r = Math.floor(o.at[1] / HEAT_CELL_M);
          if (c >= 0 && c < size.cols && r >= 0 && r < size.rows) heat[hold.team][r * size.cols + c]! += MOMENT_STEP_SEC;
        }
      }
      rows.push(row(hold, moments, last, byFlight.get(hold.flightId)?.receiverBy[hold.team] ?? null, field, nameAt));
    }
  }
  return { field: { length: field.length, width: field.width, endzone: field.endzone }, rows: rows.sort((a, b) => a.fromT - b.fromT), unsure, heat };
}

function row(
  hold: { flightId: number; fromT: number; toT: number; team: Team },
  moments: readonly Moment[],
  last: Moment,
  receiverId: number | null,
  field: FieldSpec,
  nameAt: (trackId: number, t: number) => string | null,
): TacticRow {
  const player = (trackId: number, at: Vec2, t = last.t): TacticPlayer => ({ trackId, playerId: nameAt(trackId, t), at });
  const placeAt = (trackId: number, t: number): Vec2 => moments.find((m) => m.t >= t - 1e-6)?.offence.find((s) => s.trackId === trackId)?.at ?? [0, 0];
  const inStack = new Set(stackAt(last, field).trackIds);
  // With the holder not tracked, the most open player could be the thrower.
  const open = last.holder && last.defence.length >= 6 ? options(last) : [];
  const rank = open.findIndex((o) => o.trackId === receiverId);
  const to = open[rank];
  return {
    flightId: hold.flightId,
    fromT: hold.fromT,
    toT: hold.toT,
    team: hold.team,
    stack: stackOf(moments, field),
    clogs: clogs(moments).map((c) => ({
      cutter: player(c.cutterId, placeAt(c.cutterId, c.fromT), c.fromT),
      blocker: player(c.blockerId, placeAt(c.blockerId, c.fromT), c.fromT),
      fromT: c.fromT,
      toT: c.toT,
    })),
    picture: {
      disc: last.disc,
      holder: last.holder ? player(last.holder.trackId, last.holder.at) : null,
      offence: last.offence.map((s) => ({ ...player(s.trackId, s.at), inStack: inStack.has(s.trackId) })),
      defence: last.defence.map((s) => s.at),
    },
    best: open[0] ? { player: player(open[0].trackId, open[0].at), openM: open[0].openM, throwM: open[0].throwM } : null,
    thrownTo: to ? { player: player(to.trackId, to.at), openM: to.openM, rank: rank + 1, of: open.length } : null,
  };
}

/** The other rows most like this one at the throw, the closest first, with metres a player they differ by. */
export function similarRows(row: TacticRow, rows: readonly TacticRow[], width: number, most = 5): { row: TacticRow; m: number }[] {
  const moment = (r: TacticRow): Moment => ({
    t: r.toT,
    disc: r.picture.disc,
    holder: null,
    offence: r.picture.offence.map((p) => ({ trackId: p.trackId, at: p.at, v: [0, 0] })),
    defence: r.picture.defence.map((at, k) => ({ trackId: -k - 1, at, v: [0, 0] })),
  });
  const me = moment(row);
  return rows
    .filter((r) => r.flightId !== row.flightId)
    .map((r) => ({ row: r, m: unlike(me, moment(r), width) }))
    .sort((a, b) => a.m - b.m)
    .slice(0, most);
}
