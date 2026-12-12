/**
 * A game's stat log from UltiAnalytics (README "Stat log"): the 7 on the line each point and every logged
 * throw, lined up with the film. Pure, so the panel, the routes and the naming check share it.
 *
 * The log only ever proposes: the coach maps its names to the roster and its points to the film before
 * anything uses it, and a throw it matches is offered, never applied.
 */
import { matchName, normalizeName } from "@/lib/roster-match";

/** One logged event. Times are the stat keeper's taps, in seconds into the game. */
export interface LogEvent {
  /** "offense": our team had the disc; "defense": theirs. */
  side: "offense" | "defense";
  /** UltiAnalytics' action: Catch, Drop, Throwaway, Goal, D, Pull, PullOb, Callahan, Stall, ... */
  action: string;
  passer: string | null;
  receiver: string | null;
  defender: string | null;
  t: number;
}

export interface LogPoint {
  /** Score at the end of the point. */
  ours: number;
  theirs: number;
  /** Whether we started the point on offense. */
  start: "O" | "D";
  /** Who was on the field for us, as the log names them. */
  line: string[];
  /** Length of the point as logged. */
  seconds: number;
  events: LogEvent[];
}

export interface LogGame {
  /** Date, tournament and opponent as one key, unique in a team's export. */
  key: string;
  date: string;
  tournament: string;
  opponent: string;
  points: LogPoint[];
}

/** Who the log means when it does not know: never a player. */
const NOBODY = new Set(["", "anonymous", "unknown"]);
const realName = (s: string | undefined): string | null => {
  const v = (s ?? "").trim();
  return NOBODY.has(v.toLowerCase()) ? null : v;
};

/** Rows of a CSV, with quoted fields. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim() !== ""));
}

/** The columns this reads from UltiAnalytics' "Download raw statistics in CSV format". */
const COLUMNS = ["Date/Time", "Opponent", "Line", "Our Score - End of Point", "Their Score - End of Point", "Event Type", "Action", "Passer", "Receiver", "Defender"] as const;

/**
 * The games in an UltiAnalytics export, each point with its line and events, in the order logged. Throws an
 * error the coach can read when the file is not one.
 */
export function parseUltiAnalytics(csv: string): LogGame[] {
  const [header, ...rows] = parseCsv(csv.replace(/^﻿/, ""));
  if (!header) throw new Error("The file is empty.");
  const col = new Map(header.map((h, i) => [h.trim(), i]));
  const missing = COLUMNS.filter((c) => !col.has(c));
  if (missing.length) throw new Error("This is not an UltiAnalytics stats file: use “Download raw statistics in CSV format”.");
  // The export spells it "Tournamemnt".
  const tournamentCol = col.get("Tournament") ?? col.get("Tournamemnt");
  const players = header.flatMap((h, i) => (/^Player \d+$/.test(h.trim()) ? [i] : []));
  const at = (r: string[], name: string) => r[col.get(name)!] ?? "";
  const num = (s: string) => (Number.isFinite(Number(s)) && s.trim() !== "" ? Number(s) : 0);
  const games: LogGame[] = [];
  let game = null as LogGame | null;
  let point = null as LogPoint | null;
  for (const r of rows) {
    const date = at(r, "Date/Time").trim();
    const tournament = tournamentCol === undefined ? "" : (r[tournamentCol] ?? "").trim();
    const opponent = at(r, "Opponent").trim();
    const key = `${date}|${tournament}|${opponent}`;
    if (game?.key !== key) {
      game = games.find((g) => g.key === key) ?? null;
      if (!game) games.push((game = { key, date, tournament, opponent, points: [] }));
      point = game.points.at(-1) ?? null;
    }
    const ours = num(at(r, "Our Score - End of Point"));
    const theirs = num(at(r, "Their Score - End of Point"));
    if (!point || point.ours !== ours || point.theirs !== theirs) {
      point = {
        ours,
        theirs,
        start: at(r, "Line").trim().toUpperCase() === "O" ? "O" : "D",
        line: players.map((i) => realName(r[i])).filter((n): n is string => n !== null),
        seconds: num(at(r, "Point Elapsed Seconds")),
        events: [],
      };
      game.points.push(point);
    }
    point.events.push({
      side: at(r, "Event Type").trim().toLowerCase() === "offense" ? "offense" : "defense",
      action: at(r, "Action").trim(),
      passer: realName(at(r, "Passer")),
      receiver: realName(at(r, "Receiver")),
      defender: realName(at(r, "Defender")),
      t: num(at(r, "Elapsed Time (secs)")),
    });
  }
  return games.filter((g) => g.points.length > 0);
}

/** Every name in a game's log (lines, throws, blocks), the most mentioned first. */
export function logNames(game: LogGame): string[] {
  const count = new Map<string, number>();
  const add = (n: string | null) => n && count.set(n, (count.get(n) ?? 0) + 1);
  for (const p of game.points) {
    p.line.forEach(add);
    for (const e of p.events) [e.passer, e.receiver, e.defender].forEach(add);
  }
  return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([n]) => n);
}

/**
 * A roster player for each log name, where one is clearly meant: the same name, else the one player whose
 * first name it is, else a close spelling. The coach checks every one before it is saved.
 */
export function proposeNames(names: readonly string[], roster: readonly { id: string; name: string }[]): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const n of names) {
    const key = normalizeName(n);
    const whole = roster.filter((p) => normalizeName(p.name) === key);
    const first = roster.filter((p) => normalizeName(p.name.split(/\s+/)[0] ?? "") === key);
    const m = matchName(n, roster);
    out[n] = whole.length === 1 ? whole[0]!.id : first.length === 1 ? first[0]!.id : m.status === "resolved" && whole.length + first.length === 0 ? m.player.id : null;
  }
  return out;
}

/** Where a logged point is on the film, YouTube time; null when it was not filmed. */
export type PointSpan = { startSec: number; endSec: number } | null;

/** A drone shot, YouTube time. */
export interface Shot {
  startSec: number;
  endSec: number;
}

/** A shot shorter than this is not a point (a test hover, a restart). */
const MIN_POINT_SHOT_SEC = 20;

/**
 * Which shot each point is, when the drone stopped between points: in order, matched on length (a shot runs a
 * little past its point, before the pull and after the goal), points or shots left out where the lengths
 * disagree. Null for a point no shot fits. A film filmed in one go gets nulls here, and is lined up from the
 * coach's pause on one pull instead (`spansFromPull`).
 */
export function proposePointShots(points: readonly LogPoint[], shots: readonly Shot[]): PointSpan[] {
  const fit = (p: LogPoint, s: Shot) => {
    const len = s.endSec - s.startSec;
    if (len < MIN_POINT_SHOT_SEC || p.seconds <= 0) return -Infinity;
    const r = len / p.seconds;
    // A shot holds the whole point, and not three of them.
    if (r < 0.8 || r > 3) return -Infinity;
    return 1 - Math.min(0.9, Math.abs(Math.log(r / 1.3)) / 2);
  };
  const n = points.length;
  const m = shots.length;
  const best = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = 1; i <= n; i++)
    for (let j = 1; j <= m; j++) {
      const f = fit(points[i - 1]!, shots[j - 1]!);
      best[i]![j] = Math.max(best[i - 1]![j]!, best[i]![j - 1]!, f === -Infinity ? -Infinity : best[i - 1]![j - 1]! + f);
    }
  const out: PointSpan[] = new Array<PointSpan>(n).fill(null);
  for (let i = n, j = m; i > 0 && j > 0; ) {
    const f = fit(points[i - 1]!, shots[j - 1]!);
    if (f !== -Infinity && best[i]![j] === best[i - 1]![j - 1]! + f) {
      out[i - 1] = { startSec: shots[j - 1]!.startSec, endSec: shots[j - 1]!.endSec };
      i--;
      j--;
    } else if (best[i]![j] === best[i - 1]![j]) i--;
    else j--;
  }
  return out;
}

/** The other team's pull is not logged: it comes about this long before our first logged catch. */
const UNLOGGED_PULL_SEC = 6;
/** The line walks out before the pull, and the goal is logged a moment after the catch. */
const BEFORE_PULL_SEC = 15;
const AFTER_GOAL_SEC = 5;

/** When the point's pull was, on the log's clock. */
export function logPull(p: LogPoint): number {
  const pull = p.events.find((e) => e.action.startsWith("Pull"));
  if (pull) return pull.t;
  return (p.events[0]?.t ?? 0) - UNLOGGED_PULL_SEC;
}

/**
 * Where points are on the film when it ran on through them: the coach paused on point `from`'s pull at
 * `pullSec` (YouTube time), and every later point in the same shot follows on the log's clock. Points before
 * `from`, and ones that would run past the shot, keep their `current` span.
 */
export function spansFromPull(points: readonly LogPoint[], current: readonly PointSpan[], from: number, pullSec: number, shot: Shot): PointSpan[] {
  const offset = pullSec - logPull(points[from]!);
  return points.map((p, i) => {
    if (i < from) return current[i] ?? null;
    const startSec = Math.max(shot.startSec, logPull(p) + offset - BEFORE_PULL_SEC);
    const endSec = Math.min(shot.endSec, (p.events.at(-1)?.t ?? logPull(p)) + offset + AFTER_GOAL_SEC);
    const inShot = logPull(p) + offset >= shot.startSec && logPull(p) + offset < shot.endSec;
    return inShot && endSec > startSec ? { startSec, endSec } : (current[i] ?? null);
  });
}

/** What the coach saved: the game, its names on the roster, and its points on the film. */
export interface SavedLog {
  game: LogGame;
  /** Whose log it is: our team (""), or another team on the film (game film of other teams). */
  team: string;
  /** Log name to roster player; null for a name the coach left unmatched. */
  names: Record<string, string | null>;
  /** One per point, in the game's order. */
  spans: PointSpan[];
}

/** One point on the film, with its line as roster players (YouTube time). */
export interface FilmPoint {
  index: number;
  startSec: number;
  endSec: number;
  line: Set<string>;
  /** Some of the 7 on the line are not matched to the roster: the line cannot rule anyone out. */
  partial: boolean;
}

/** The points on the film with their lines, in film order. */
export function filmPoints(log: SavedLog): FilmPoint[] {
  return log.game.points
    .flatMap((p, index) => {
      const span = log.spans[index];
      if (!span) return [];
      const line = new Set(p.line.map((n) => log.names[n]).filter((id): id is string => Boolean(id)));
      return [{ index, ...span, line, partial: line.size < p.line.length }];
    })
    .sort((a, b) => a.startSec - b.startSec);
}

/** The point a YouTube time falls in, if any. */
export function pointAt(points: readonly FilmPoint[], sec: number): FilmPoint | null {
  return points.find((p) => p.startSec <= sec && sec < p.endSec) ?? null;
}

/**
 * The line as "Not them" answers: every one of our players not on the line, for each track that starts in a
 * point, so every candidate list (suggestions, "Name everyone here", "Find all", number reads) offers only the
 * 7. A point whose line is not all matched to the roster rules nobody out. Merged with the coach's own
 * answers; never saved as theirs.
 */
export function lineRejections(
  points: readonly FilmPoint[],
  tracks: readonly { trackId: number; firstT: number }[],
  offsetSec: number,
  ourPlayers: readonly string[],
  rejected: ReadonlyMap<string, ReadonlySet<number>>,
): Map<string, Set<number>> {
  const out = new Map([...rejected].map(([p, s]) => [p, new Set(s)]));
  if (!points.length) return out;
  for (const t of tracks) {
    const point = pointAt(points, t.firstT + offsetSec);
    if (!point || point.partial) continue;
    for (const p of ourPlayers) if (!point.line.has(p)) out.set(p, (out.get(p) ?? new Set()).add(t.trackId));
  }
  return out;
}

/** A name on a track in a point where that player was not on the line: likely a wrong name. YouTube time. */
export interface OffLineName {
  trackId: number;
  playerId: string;
  startSec: number;
  endSec: number;
  /** The game's point, counted from 1, and the score after it. */
  point: number;
  score: string;
}

/** Names where the log says the player was on the bench. */
export function offLineNames(
  log: SavedLog,
  labels: readonly { trackId: number; playerId: string; startT: number; endT: number }[],
  offsetSec: number,
  ourPlayers: ReadonlySet<string>,
): OffLineName[] {
  const points = filmPoints(log).filter((p) => !p.partial);
  const out: OffLineName[] = [];
  for (const l of labels) {
    if (!ourPlayers.has(l.playerId)) continue;
    const startSec = l.startT + offsetSec;
    const endSec = l.endT + offsetSec;
    // Judged where the name and the point overlap most; a name running from one point into the next is judged on both.
    for (const p of points) {
      const overlap = Math.min(endSec, p.endSec) - Math.max(startSec, p.startSec);
      if (overlap < 1 || p.line.has(l.playerId)) continue;
      const lp = log.game.points[p.index]!;
      out.push({ trackId: l.trackId, playerId: l.playerId, startSec: Math.max(startSec, p.startSec), endSec: Math.min(endSec, p.endSec), point: p.index + 1, score: `${lp.ours}-${lp.theirs}` });
    }
  }
  return out.sort((a, b) => a.startSec - b.startSec);
}

/** A throw of ours as logged: caught (a Catch or a Goal) or not (a Drop or a Throwaway). */
export interface LogThrow {
  point: number;
  passer: string;
  receiver: string | null;
  caught: boolean;
  action: string;
  t: number;
}

const THROW_ACTIONS = new Set(["Catch", "Goal", "Drop", "Throwaway"]);

/** Our logged throws in a point, in order. */
export function logThrows(p: LogPoint, point: number): LogThrow[] {
  return p.events
    .filter((e) => e.side === "offense" && e.passer && THROW_ACTIONS.has(e.action))
    .map((e) => ({ point, passer: e.passer!, receiver: e.receiver, caught: e.action === "Catch" || e.action === "Goal", action: e.action, t: e.t }));
}

/** A tap and the catch it logs agree within this (the keeper taps after seeing it). */
export const TAP_MATCH_SEC = 3;

/**
 * Logged throws matched to the tracker's flights, in order within each point: the shift between the log's clock
 * and the film that lines up the most of them (each within `TAP_MATCH_SEC` of a flight's end), never crossing.
 * Flights left over are the other team's, or ones the keeper missed. Returns flight id to logged throw.
 */
export function matchLogThrows(log: SavedLog, flights: readonly { flightId: number; endSec: number }[]): Map<number, LogThrow> {
  const out = new Map<number, LogThrow>();
  for (const p of filmPoints(log)) {
    const throws = logThrows(log.game.points[p.index]!, p.index + 1);
    const inPoint = flights.filter((f) => f.endSec >= p.startSec && f.endSec < p.endSec).sort((a, b) => a.endSec - b.endSec);
    if (!throws.length || !inPoint.length) continue;
    let best: { n: number; err: number; pairs: [number, number][] } | null = null;
    const shifts = new Set<number>();
    for (const t of throws) for (const f of inPoint) shifts.add(Math.round((f.endSec - t.t) * 10) / 10);
    for (const shift of shifts) {
      const m = orderedMatch(throws.map((t) => t.t + shift), inPoint.map((f) => f.endSec));
      if (!best || m.n > best.n || (m.n === best.n && m.err < best.err)) best = m;
    }
    // One lucky pair says nothing about the shift.
    if (!best || best.n < Math.min(2, throws.length)) continue;
    for (const [i, j] of best.pairs) out.set(inPoint[j]!.flightId, throws[i]!);
  }
  return out;
}

/** The most pairs (a[i], b[j]) within `TAP_MATCH_SEC` in the same order, least total error on ties. */
function orderedMatch(a: readonly number[], b: readonly number[]) {
  const n = a.length;
  const m = b.length;
  const cnt = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  const err = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  const better = (c1: number, e1: number, c2: number, e2: number) => c1 > c2 || (c1 === c2 && e1 < e2);
  for (let i = 1; i <= n; i++)
    for (let j = 1; j <= m; j++) {
      let c = cnt[i - 1]![j]!;
      let e = err[i - 1]![j]!;
      if (better(cnt[i]![j - 1]!, err[i]![j - 1]!, c, e)) [c, e] = [cnt[i]![j - 1]!, err[i]![j - 1]!];
      const d = Math.abs(a[i - 1]! - b[j - 1]!);
      if (d <= TAP_MATCH_SEC && better(cnt[i - 1]![j - 1]! + 1, err[i - 1]![j - 1]! + d, c, e)) [c, e] = [cnt[i - 1]![j - 1]! + 1, err[i - 1]![j - 1]! + d];
      cnt[i]![j] = c;
      err[i]![j] = e;
    }
  const pairs: [number, number][] = [];
  for (let i = n, j = m; i > 0 && j > 0; ) {
    const d = Math.abs(a[i - 1]! - b[j - 1]!);
    if (d <= TAP_MATCH_SEC && cnt[i]![j] === cnt[i - 1]![j - 1]! + 1 && Math.abs(err[i]![j]! - (err[i - 1]![j - 1]! + d)) < 1e-9) {
      pairs.push([i - 1, j - 1]);
      i--;
      j--;
    } else if (cnt[i]![j] === cnt[i - 1]![j] && err[i]![j] === err[i - 1]![j]) i--;
    else j--;
  }
  return { n: cnt[n]![m]!, err: err[n]![m]!, pairs: pairs.reverse() };
}

/** One player's numbers in the filmed points: the log's against the app's. */
export interface StatCheckRow {
  playerId: string;
  log: { throws: number; catches: number };
  film: { throws: number; catches: number };
}

/**
 * Throws and catches per player over the points on the film, from the log and from the app's throws (as the
 * coach named and picked them). Rows where they differ: a wrong name, a missed flight, or a keeper's slip.
 */
export function statCheck(log: SavedLog, throws: readonly { endSec: number; thrower: { playerId: string | null }; receiver: { playerId: string | null }; incomplete: boolean }[]): StatCheckRow[] {
  const rows = new Map<string, StatCheckRow>();
  const row = (id: string) => {
    let r = rows.get(id);
    if (!r) rows.set(id, (r = { playerId: id, log: { throws: 0, catches: 0 }, film: { throws: 0, catches: 0 } }));
    return r;
  };
  const points = filmPoints(log);
  for (const p of points)
    for (const t of logThrows(log.game.points[p.index]!, p.index + 1)) {
      const from = log.names[t.passer];
      const to = t.receiver ? log.names[t.receiver] : null;
      if (from) row(from).log.throws++;
      if (to && t.caught) row(to).log.catches++;
    }
  const ours = new Set(Object.values(log.names).filter((id): id is string => Boolean(id)));
  for (const t of throws) {
    if (!pointAt(points, t.endSec)) continue;
    if (t.thrower.playerId && ours.has(t.thrower.playerId)) row(t.thrower.playerId).film.throws++;
    if (t.receiver.playerId && !t.incomplete && ours.has(t.receiver.playerId)) row(t.receiver.playerId).film.catches++;
  }
  return [...rows.values()]
    .filter((r) => r.log.throws !== r.film.throws || r.log.catches !== r.film.catches)
    .sort((a, b) => b.log.throws + b.log.catches - (a.log.throws + a.log.catches));
}
