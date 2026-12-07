import { isOurs } from "./teams";
import type { Clip, Player } from "./types";

export interface FilmPlayers<P> {
  /** Players in this film's saved clips, most clips first (then by name). */
  withClips: { player: P; count: number }[];
  /** Our team's players with no saved clip in this film yet, by name. */
  without: P[];
}

/** Who has feedback from this film so far, and who has none: counts saved (accepted) clips only. */
export function filmPlayers<P extends Pick<Player, "id" | "name" | "team">>(clips: readonly Pick<Clip, "status" | "playerIds">[], roster: readonly P[]): FilmPlayers<P> {
  const counts = new Map<string, number>();
  for (const c of clips) {
    if (c.status !== "accepted") continue;
    for (const id of c.playerIds) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const byName = (a: P, b: P) => a.name.localeCompare(b.name);
  const withClips = roster
    .filter((p) => counts.has(p.id))
    .map((player) => ({ player, count: counts.get(player.id)! }))
    .sort((a, b) => b.count - a.count || byName(a.player, b.player));
  const without = roster.filter((p) => !counts.has(p.id) && isOurs(p)).sort(byName);
  return { withClips, without };
}
