import { storedSetting } from "./stored-setting";

/** At most this many clip ids are remembered as watched; the oldest are forgotten first. */
export const MAX_WATCHED = 2000;

/** Clip ids watched in this browser, oldest first, from what was stored; anything unreadable is dropped. */
export function parseWatched(raw: string | null): string[] {
  try {
    const v: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** The list with `id` added as the most recent, kept to MAX_WATCHED. */
export function addWatched(list: readonly string[], id: string, max = MAX_WATCHED): string[] {
  if (list.at(-1) === id) return [...list];
  return [...list.filter((x) => x !== id), id].slice(-max);
}

/** Which clips this browser has played on a player page: the rest are marked "New". */
export const watchedClips = storedSetting<string[]>("film-room:watched-clips", parseWatched, (ids) => (ids.length ? JSON.stringify(ids) : null));
