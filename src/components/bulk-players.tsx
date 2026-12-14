"use client";

import { useState } from "react";
import type { Player } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/input";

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
    <div className="mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-border p-2 text-sm" role="group" aria-label="Selected clips">
      <span className="tabular-nums text-muted-foreground">
        {count} {count === 1 ? "clip" : "clips"} selected
      </span>
      <NativeSelect aria-label="Player for selected clips" className="w-auto text-sm" value={playerId} onChange={(e) => setPlayerId(e.target.value)}>
        <option value="">Choose a player…</option>
        {roster.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </NativeSelect>
      <Button variant="outline" type="button" disabled={busy || !count || !playerId} onClick={() => onApply(playerId, true)}>
        Add to selected
      </Button>
      <Button variant="outline" type="button" disabled={busy || !count || !playerId} onClick={() => onApply(playerId, false)}>
        Remove from selected
      </Button>
      <button type="button" className="ml-auto text-muted-foreground underline-offset-2 hover:text-foreground hover:underline" onClick={onDone}>
        Done
      </button>
    </div>
  );
}
