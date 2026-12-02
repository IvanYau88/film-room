/**
 * How a film is named and dated for the coach. Films are often added days after they were played, with titles
 * like "11 9 practice", so the date stored when the film was added (`filmedOn`) can be wrong. A month and day at
 * the start of the title win: "11 9 practice" played on Nov 9 reads "Practice, Sun Nov 9".
 */

export interface FilmName {
  /** The day it was played (YYYY-MM-DD): from the title when it starts with one, else `filmedOn`. */
  playedOn: string;
  /** What it was, from the rest of the title ("Practice", "Scrim"); the whole title when it has no date. */
  kind: string;
  /** "Practice, Sun Nov 9" for a dated title; the title as typed otherwise. */
  display: string;
  /** Whether the date came from the title. */
  fromTitle: boolean;
}

// "11 9 practice", "11/9 practice", "11-14 scrim", "11.9.26 practice", "UTD Ultimate - 11 9 practice".
const DATED = /^(?:.*?\s[-–:]\s)?(\d{1,2})[\s/.-](\d{1,2})(?:[\s/.-](\d{2}|\d{4}))?(?:\s+|$)(.*)$/;

const pad = (n: number) => String(n).padStart(2, "0");

function iso(y: number, m: number, d: number): string | null {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null;
}

function sentenceCase(s: string): string {
  const t = s.trim();
  return t ? t[0]!.toUpperCase() + t.slice(1) : "";
}

/** "Sun Nov 9" for a YYYY-MM-DD day, in any time zone. */
export function shortDay(day: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" })
    .formatToParts(new Date(`${day}T12:00:00Z`));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("weekday")} ${part("month")} ${part("day")}`;
}

/** "November 9, 2026" for a YYYY-MM-DD day, in any time zone. */
export function longDay(day: string): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" });
}

/**
 * The film's name and day. A title date with no year takes the year that puts it on or before the day the film
 * was added (a film is added after it is played), so a December film added in January lands in December.
 */
export function filmName(title: string, filmedOn: string): FilmName {
  const plain = { playedOn: filmedOn, kind: title.trim(), display: title.trim(), fromTitle: false };
  const m = DATED.exec(title.trim());
  if (!m) return plain;
  const month = Number(m[1]);
  const day = Number(m[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return plain;
  const added = filmedOn.slice(0, 10);
  let year: number;
  if (m[3]) year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  else {
    year = Number(added.slice(0, 4));
    const same = iso(year, month, day);
    if (same && same > added) year -= 1;
  }
  const playedOn = iso(year, month, day);
  if (!playedOn) return plain;
  const kind = sentenceCase(m[4] ?? "") || "Film";
  return { playedOn, kind, display: `${kind}, ${shortDay(playedOn)}`, fromTitle: true };
}
