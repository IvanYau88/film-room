"use client";

import { useState } from "react";
import type { Player } from "@/lib/types";
import { btn, field } from "./ui";

/** With saved clips selected: add one player to all of them, or take one off all of them. */
export function BulkPlayersBar({
  count,
  roster,
  busy,
  onApply,
  onDone,
}: {
  count: number;
  roster: readonly Player[];
  busy: boolean;
  onApply: (playerId: string, add: boolean) => void;
  onDone: () => void;
}) {
  const [playerId, setPlayerId] = useState("");
  return (
    <div className="mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-line p-2 text-sm" role="group" aria-label="Selected clips">
      <span className="tabular-nums text-soft">
        {count} {count === 1 ? "clip" : "clips"} selected
      </span>
      <select aria-label="Player for selected clips" className={`${field} w-auto text-sm`} value={playerId} onChange={(e) => setPlayerId(e.target.value)}>
        <option value="">Choose a player…</option>
        {roster.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      <button type="button" className={btn} disabled={busy || !count || !playerId} onClick={() => onApply(playerId, true)}>
        Add to selected
      </button>
      <button type="button" className={btn} disabled={busy || !count || !playerId} onClick={() => onApply(playerId, false)}>
        Remove from selected
      </button>
      <button type="button" className="ml-auto text-soft underline-offset-2 hover:text-ink hover:underline" onClick={onDone}>
        Done
      </button>
    </div>
  );
}
