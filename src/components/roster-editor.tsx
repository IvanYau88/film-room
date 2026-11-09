"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import type { Player } from "@/lib/types";
import { btn, btnDanger, btnPrimary, field } from "./ui";

function Row({ player, onChanged }: { player: Player; onChanged: () => void }) {
  const [name, setName] = useState(player.name);
  const [error, setError] = useState<string | null>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  // The row may sit at the bottom of the screen, so bring its refusal into view.
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: "nearest" });
  }, [error]);
  const dirty = name.trim() !== player.name && name.trim().length > 0;

  async function call(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    }
  }

  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-2">
      <input className={field} value={name} onChange={(e) => setName(e.target.value)} aria-label={`Name for ${player.name}`} maxLength={60} />
      <button type="button" className={btn} disabled={!dirty} onClick={() => call(() => api(`/api/players/${player.id}`, { method: "PATCH", body: { name } }))}>
        Save
      </button>
      <button
        type="button"
        className={btnDanger}
        aria-label={`Remove ${player.name}`}
        onClick={() => {
          if (confirm(`Remove ${player.name}? Their clips stay on the films but are no longer linked to them, and their account waits for a new roster name.`)) {
            void call(() => api(`/api/players/${player.id}`, { method: "DELETE" }));
          }
        }}
      >
        Remove
      </button>
      {error && (
        <p ref={errorRef} role="alert" className="col-span-full text-sm text-negative">
          {error}
        </p>
      )}
    </li>
  );
}

export function RosterEditor({ players }: { players: Player[] }) {
  const router = useRouter();
  const [newName, setNewName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const refresh = () => router.refresh();

  return (
    <div className="space-y-4">
      <form
        className="flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          setError(null);
          try {
            await api("/api/players", { body: { name: newName } });
            setNewName("");
            refresh();
          } catch (err) {
            setError(err instanceof Error ? err.message : "Could not add that player");
          }
        }}
      >
        <input className={field} value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Add a player" aria-label="New player name" maxLength={60} />
        <button type="submit" className={btnPrimary} disabled={!newName.trim()}>
          Add
        </button>
      </form>
      {error && (
        <p role="alert" className="text-sm text-negative">
          {error}
        </p>
      )}
      <ul className="space-y-2">
        {players.map((p) => (
          <Row key={`${p.id}:${p.name}`} player={p} onChanged={refresh} />
        ))}
      </ul>
    </div>
  );
}
