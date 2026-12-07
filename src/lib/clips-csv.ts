import { formatTime } from "./clip-range";
import { TAG_LABELS, type Clip, type Player } from "./types";

const HEADER = ["Start", "End", "Seconds", "Kind", "Players", "Note", "Coach note", "Link"];

/** One row per clip in time order, with a YouTube link that opens at its start. */
function clipRows(clips: readonly Clip[], names: ReadonlyMap<string, string>, youtubeId: string): (string | number)[][] {
  return [...clips]
    .sort((a, b) => a.startSec - b.startSec)
    .map((c) => [
      formatTime(c.startSec),
      formatTime(c.endSec),
      Math.round((c.endSec - c.startSec) * 10) / 10,
      TAG_LABELS[c.tag],
      c.playerIds.map((id) => names.get(id) ?? "").filter(Boolean).join(", "),
      c.note,
      c.coachNote,
      `https://www.youtube.com/watch?v=${encodeURIComponent(youtubeId)}&t=${Math.floor(c.startSec)}s`,
    ]);
}

/** CRLF and a byte order mark, so Excel opens it as UTF-8 with names like "Zoë" intact. */
function toCsv(rows: readonly (readonly (string | number)[])[]): string {
  return "\uFEFF" + rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}

/**
 * A film's clips as a spreadsheet. Coach-only (it carries coach notes); built in the browser from what the review
 * screen already has.
 */
export function clipsCsv(clips: readonly Clip[], roster: readonly Pick<Player, "id" | "name">[], youtubeId: string): string {
  const names = new Map(roster.map((p) => [p.id, p.name]));
  return toCsv([HEADER, ...clipRows(clips, names, youtubeId)]);
}

function cell(v: string | number): string {
  if (typeof v === "number") return String(v);
  // A note starting with = + - @ would run as a formula in a spreadsheet: keep it text.
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** A file name from the film's name: letters, digits, spaces and dashes only. */
export function csvFileName(filmName: string): string {
  const base = filmName.replace(/[^\p{L}\p{N} -]+/gu, " ").replace(/\s+/g, " ").trim();
  return `${base || "film"} clips.csv`;
}

/** One film's clips for the team-wide spreadsheet: the film's shown name and date, its video, its clips. */
export interface FilmClips {
  name: string;
  playedOn: string;
  youtubeId: string;
  clips: readonly Clip[];
}

/**
 * Every film's clips in one spreadsheet, newest film first and in time order within a film, with the film and its
 * date in front of the per-clip columns of `clipsCsv`.
 */
export function teamClipsCsv(films: readonly FilmClips[], roster: readonly Pick<Player, "id" | "name">[]): string {
  const names = new Map(roster.map((p) => [p.id, p.name]));
  const rows: (string | number)[][] = [["Film", "Date", ...HEADER]];
  for (const f of [...films].sort((a, b) => b.playedOn.localeCompare(a.playedOn))) {
    for (const row of clipRows(f.clips, names, f.youtubeId)) rows.push([f.name, f.playedOn, ...row]);
  }
  return toCsv(rows);
}
