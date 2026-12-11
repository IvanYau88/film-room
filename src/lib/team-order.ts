import type { ClipMix } from "./types";

/** How the Team page orders the players: by name, most clips first, or longest without a clip first. */
export type TeamOrder = "name" | "most" | "oldest";

export const TEAM_ORDERS: readonly TeamOrder[] = ["name", "most", "oldest"];

/**
 * The players in `order`. Ties fall back to the name. "Longest without a clip" puts players with no clips at
 * all first, then the oldest latest-clip date: the ones the coach has not given feedback to lately.
 */
export function orderTeam<P extends { id: string; name: string }>(players: readonly P[], mix: Readonly<Record<string, ClipMix>>, order: TeamOrder): P[] {
  const byName = (a: P, b: P) => a.name.localeCompare(b.name);
  const total = (p: P) => mix[p.id]?.total ?? 0;
  const last = (p: P) => mix[p.id]?.lastFilmedOn ?? "";
  const sorted = [...players];
  if (order === "most") sorted.sort((a, b) => total(b) - total(a) || byName(a, b));
  else if (order === "oldest") sorted.sort((a, b) => last(a).localeCompare(last(b)) || byName(a, b));
  else sorted.sort(byName);
  return sorted;
}

/** The Team page shows the search box from this many players. */
export const TEAM_SEARCH_FROM = 8;

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Whether a player's name has every typed word in it, ignoring case and accents ("zoe" finds "Zoë"). */
export function nameMatches(name: string, query: string): boolean {
  const words = fold(query).split(/\s+/).filter(Boolean);
  const text = fold(name);
  return words.every((w) => text.includes(w));
}
