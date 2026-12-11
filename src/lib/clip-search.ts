import { filmName } from "./film-title";

/** A player page shows the search box from this many clips. */
export const CLIP_SEARCH_FROM = 6;

/**
 * Whether a clip matches what was typed: every word in its note, its film's title, or the film's shown date
 * ("nov 9", "monday").
 */
export function clipMatches(clip: { note: string; film: { title: string; filmedOn: string } }, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const name = filmName(clip.film.title, clip.film.filmedOn);
  const day = new Date(`${name.playedOn}T12:00:00Z`);
  const text = [
    clip.note,
    clip.film.title,
    name.display,
    day.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }),
    day.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }),
  ]
    .join(" ")
    .toLowerCase()
    .replace(/,/g, "");
  return words.every((w) => text.includes(w));
}
