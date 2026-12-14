/**
 * A game's stat log from UltiAnalytics (README "Stat log"): the 7 on the line each point and every logged
 * throw, with its points placed on the film. Pure, so the panel, the routes and the naming check share it.
 *
 * The log only ever proposes: the coach maps its names to the roster and its points to the film before
 * anything uses it.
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

/** A drone shot, YouTube time, with the players already named in it (tracks starting in the shot). */
export interface Shot {
  startSec: number;
  endSec: number;
  named: string[];
}

/** A shot needs this many players named in it to say which point it is. */
const MIN_NAMED = 3;
/** And its names must be this much like a point's line (shared over either), with the sideline named too. */
const MIN_ALIKE = 0.5;

/**
 * Which shot each point is, from the names already given: in order, each point to the shot whose named players
 * are most like its line. The log's own times cannot do it: a stat keeper often enters a run of throws at once
 * (the BBQ log has throws 4 s apart after two minutes of nothing, a 6 s point and an 11 minute one), and shot
 * lengths matched only 1 of 10 points on the BBQ film. Null where no shot is clearly that point.
 */
export function proposePointShots(points: readonly LogPoint[], shots: readonly Shot[], names: Readonly<Record<string, string | null>>): PointSpan[] {
  const lines = points.map((p) => new Set(p.line.map((n) => names[n]).filter((id): id is string => Boolean(id))));
  const alike = (i: number, j: number) => {
    const named = new Set(shots[j]!.named);
    if (named.size < MIN_NAMED || lines[i]!.size === 0) return -Infinity;
    const both = [...lines[i]!].filter((p) => named.has(p)).length;
    const a = both / (lines[i]!.size + named.size - both);
    return a >= MIN_ALIKE ? a : -Infinity;
  };
  const n = points.length;
  const m = shots.length;
  const best = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = 1; i <= n; i++)
    for (let j = 1; j <= m; j++) best[i]![j] = Math.max(best[i - 1]![j]!, best[i]![j - 1]!, best[i - 1]![j - 1]! + alike(i - 1, j - 1));
  const out: PointSpan[] = new Array<PointSpan>(n).fill(null);
  for (let i = n, j = m; i > 0 && j > 0; ) {
    const a = alike(i - 1, j - 1);
    if (a !== -Infinity && best[i]![j] === best[i - 1]![j - 1]! + a) {
      out[i - 1] = { startSec: shots[j - 1]!.startSec, endSec: shots[j - 1]!.endSec };
      i--;
      j--;
    } else if (best[i]![j] === best[i - 1]![j]) i--;
    else j--;
  }
  return out;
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
 * 7. People off the field (`offField`: the bench and the sideline, where the field is mapped) are not on the
 * line and are left alone: on the BBQ film the coach named players on the sideline too (20 in one shot). A
 * point whose line is not all matched to the roster rules nobody out. Merged with the coach's own answers;
 * never saved as theirs.
 */
export function lineRejections(
  points: readonly FilmPoint[],
  tracks: readonly { trackId: number; firstT: number }[],
  offsetSec: number,
  ourPlayers: readonly string[],
  rejected: ReadonlyMap<string, ReadonlySet<number>>,
  offField: ReadonlySet<number> = new Set(),
): Map<string, Set<number>> {
  const out = new Map([...rejected].map(([p, s]) => [p, new Set(s)]));
  if (!points.length) return out;
  for (const t of tracks) {
    if (offField.has(t.trackId)) continue;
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
