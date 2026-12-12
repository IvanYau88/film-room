"use client";

import { filmPlayers } from "@/lib/film-players";
import type { Clip, Player } from "@/lib/types";

/** Under the saved clips: who has feedback from this film so far, and which of our players have none yet. */
export function FilmPlayersSummary({ clips, roster }: { clips: readonly Clip[]; roster: readonly Player[] }) {
  const { withClips, without } = filmPlayers(clips, roster);
  if (!withClips.length) return null;
  return (
    <section aria-label="Players in this film" className="mt-4 text-sm">
      <h3 className="mb-1 font-medium">Players in this film&rsquo;s clips</h3>
      <p className="text-muted-foreground" data-with-clips>
        {withClips.map(({ player, count }, k) => (
          <span key={player.id}>
            {k > 0 && ", "}
            {player.name} <span className="tabular-nums">{count}</span>
          </span>
        ))}
      </p>
      {without.length > 0 && (
        <details className="mt-1 text-muted-foreground">
          <summary className="cursor-pointer">
            No clips yet: {without.length} {without.length === 1 ? "player" : "players"}
          </summary>
          <p className="mt-1" data-without-clips>
            {without.map((p) => p.name).join(", ")}
          </p>
        </details>
      )}
    </section>
  );
}
