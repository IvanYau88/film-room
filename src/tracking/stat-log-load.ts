import type { Repo } from "@/db/repo";
import { teamOf } from "@/lib/teams";
import { loadOffField } from "./field-load";
import type { Player } from "@/lib/types";
import { filmPoints, lineRejections } from "./stat-log";

/**
 * The coach's "Not them" answers plus the film's lines from its stat log (for the log's team's players), for the
 * routes that offer names (suggestions, the queue, "Name everyone here", "Find all", number reads). Without a
 * log, the answers as they are.
 */
export async function rejectionsWithLines(
  repo: Repo,
  filmId: string,
  run: Parameters<typeof loadOffField>[1],
  tracks: readonly { trackId: number; firstT: number }[],
  rejected: Map<string, Set<number>>,
  players?: readonly Player[],
): Promise<Map<string, Set<number>>> {
  const log = await repo.getStatLog(filmId);
  if (!log) return rejected;
  const ours = (players ?? (await repo.listPlayers())).filter((p) => teamOf(p) === log.team).map((p) => p.id);
  return lineRejections(filmPoints(log), tracks, run.youtubeOffsetSec, ours, rejected, await loadOffField(repo, run));
}
