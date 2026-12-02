"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import type { Player } from "@/lib/types";
import { JERSEY_NUMBER, parseRosterLine } from "@/tracking/numbers";
import { btn, btnDanger, btnPrimary, field } from "./ui";

function Row({ player, onChanged }: { player: Player; onChanged: () => void }) {
  const [name, setName] = useState(player.name);
  const [number, setNumber] = useState(player.number ?? "");
  const [error, setError] = useState<string | null>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  // The row may sit at the bottom of the screen, so bring its refusal into view.
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: "nearest" });
  }, [error]);
  const nameDirty = name.trim() !== player.name && name.trim().length > 0;
  const numberDirty = number.trim() !== (player.number ?? "");
  const dirty = (nameDirty || numberDirty) && (number.trim() === "" || JERSEY_NUMBER.test(number.trim()));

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
    <li className="grid grid-cols-[minmax(0,1fr)_4rem_auto_auto] gap-2">
      <input className={field} value={name} onChange={(e) => setName(e.target.value)} aria-label={`Name for ${player.name}`} maxLength={60} />
      <input
        className={field}
        value={number}
        onChange={(e) => setNumber(e.target.value)}
        placeholder="#"
        inputMode="numeric"
        aria-label={`Jersey number for ${player.name}`}
        maxLength={2}
      />
      <button
        type="button"
        className={btn}
        disabled={!dirty}
        onClick={() =>
          call(() =>
            api(`/api/players/${player.id}`, {
              method: "PATCH",
              body: { ...(nameDirty ? { name } : {}), ...(numberDirty ? { number: number.trim() } : {}) },
            }),
          )
        }
      >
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

/** One team's players: ours, or another team's when `team` is its name. */
export function RosterEditor({ players, team }: { players: Player[]; team?: string }) {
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
            await api("/api/players", { body: team ? { name: newName, team } : { name: newName } });
            setNewName("");
            refresh();
          } catch (err) {
            setError(err instanceof Error ? err.message : "Could not add that player");
          }
        }}
      >
        <input className={field} value={newName} onChange={(e) => setNewName(e.target.value)} placeholder={team ? `Add a ${team} player` : "Add a player"} aria-label={team ? `New ${team} player name` : "New player name"} maxLength={60} />
        <button type="submit" className={btnPrimary} disabled={!newName.trim()}>
          Add
        </button>
      </form>
      {error && (
        <p role="alert" className="text-sm text-negative">
          {error}
        </p>
      )}
      <ul className="space-y-2" aria-label={team ? `${team} players` : "Our players"}>
        {players.map((p) => (
          <Row key={`${p.id}:${p.name}`} player={p} onChanged={refresh} />
        ))}
      </ul>
    </div>
  );
}

/** Add another team and its players at once: a team name and one player name per line. */
export function AddTeam() {
  const router = useRouter();
  const [team, setTeam] = useState("");
  const [names, setNames] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = [...new Set(names.split("\n").map((n) => n.trim()).filter(Boolean))];

  return (
    <form
      className="space-y-2"
      onSubmit={async (e) => {
        e.preventDefault();
        setError(null);
        setBusy(true);
        const failed: string[] = [];
        for (const line of list) {
          const { name, number } = parseRosterLine(line);
          try {
            await api("/api/players", { body: { name, team: team.trim(), ...(number ? { number } : {}) } });
          } catch {
            failed.push(line);
          }
        }
        setBusy(false);
        setNames(failed.join("\n"));
        if (failed.length) setError(`Could not add ${failed.join(", ")} (already on ${team.trim()}?)`);
        else setTeam("");
        router.refresh();
      }}
    >
      <input className={field} value={team} onChange={(e) => setTeam(e.target.value)} placeholder="Team name, e.g. Colorado" aria-label="Other team name" maxLength={60} />
      <textarea
        className={`${field} min-h-32`}
        value={names}
        onChange={(e) => setNames(e.target.value)}
        placeholder="One player per line, with a jersey number if you like: Sam #23"
        aria-label="Players to add, one per line"
      />
      <button type="submit" className={btnPrimary} disabled={busy || !team.trim() || list.length === 0}>
        {busy ? "Adding..." : `Add ${list.length || ""} ${list.length === 1 ? "player" : "players"}`}
      </button>
      {error && (
        <p role="alert" className="text-sm text-negative">
          {error}
        </p>
      )}
    </form>
  );
}
