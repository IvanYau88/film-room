import { formatTime } from "./clip-range";
import { TAG_LABELS, type Clip, type Player } from "./types";

/**
 * A film's clips as a spreadsheet: one row per clip in time order, with a YouTube link that opens at its start.
 * Coach-only (it carries coach notes); built in the browser from what the review screen already has.
 */
export function clipsCsv(clips: readonly Clip[], roster: readonly Pick<Player, "id" | "name">[], youtubeId: string): string {
  const names = new Map(roster.map((p) => [p.id, p.name]));
  const rows: (string | number)[][] = [["Start", "End", "Seconds", "Kind", "Players", "Note", "Coach note", "Link"]];
  for (const c of [...clips].sort((a, b) => a.startSec - b.startSec)) {
    rows.push([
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
  // CRLF and a byte order mark, so Excel opens it as UTF-8 with names like "Zoë" intact.
  return "\uFEFF" + rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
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
