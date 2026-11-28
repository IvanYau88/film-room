"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { formatTime } from "@/lib/clip-range";
import type { Crossing } from "@/tracking/crossings";
import { btn } from "./ui";

interface Props {
  filmId: string;
  /** The shot being watched, YouTube seconds. */
  shot: { start: number; end: number } | null;
  names: ReadonlyMap<string, string>;
  onGo: (t: number) => void;
}

/** The server reads at most this much at once (`.../tracking/crossings`). */
const MAX_WINDOW_SEC = 300;

/**
 * Crossings to check in the shot being watched (`src/tracking/crossings.ts`): where two players overlapped, the
 * most common place for names to swap. Check pauses just after they come apart; a swap is fixed on the box
 * with "Swap here". "Looks right" only clears the row here.
 */
export function CrossingsPanel({ filmId, shot, names, onGo }: Props) {
  const [answer, setAnswer] = useState<{ forShot: number; crossings: Crossing[] } | null>(null);
  const [done, setDone] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const find = async () => {
    if (!shot) return;
    setBusy(true);
    setError(null);
    try {
      const to = Math.min(shot.end, shot.start + MAX_WINDOW_SEC);
      const res = await api<{ crossings: Crossing[] }>(`/api/films/${filmId}/tracking/crossings?from=${shot.start}&to=${to}`);
      setAnswer({ forShot: shot.start, crossings: res.crossings });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not look for crossings");
    } finally {
      setBusy(false);
    }
  };

  const who = (playerId: string | null, trackId: number) => (playerId ? (names.get(playerId) ?? "Unknown") : `track ${trackId}`);
  const key = (c: Crossing) => `${c.a}:${c.b}:${c.startT}`;
  const rows = answer && answer.forShot === shot?.start ? answer.crossings.filter((c) => !done.has(key(c))) : [];

  return (
    <details className="glass rounded-xl p-3 text-sm">
      <summary className="cursor-pointer font-semibold text-ink">Crossings</summary>
      <div className="mt-2 space-y-2">
        <p className="text-xs text-soft">
          Where two players overlapped, names can swap. Check pauses once they are apart: if the names are on the wrong
          players, click one of the boxes and use Swap here.
        </p>
        <button type="button" className={btn} disabled={busy || !shot} onClick={() => void find()}>
          {shot ? `Find crossings in this shot (${formatTime(shot.start)})` : "Play a shot to look for crossings"}
        </button>
        {error && (
          <p className="text-negative" role="alert">
            {error}
          </p>
        )}
        {answer && answer.forShot === shot?.start && rows.length === 0 && (
          <p className="text-soft">{answer.crossings.length ? "All checked." : "No crossings of named players in this shot."}</p>
        )}
        {rows.length > 0 && (
          <ul className="space-y-1.5" aria-label="Crossings">
            {rows.map((c) => (
              <li key={key(c)} className="flex flex-wrap items-center gap-2 rounded-lg border border-line p-2">
                <span className="tnum font-mono text-soft">{formatTime(c.startT)}</span>
                <span className="font-medium">
                  {who(c.playerA, c.a)} × {who(c.playerB, c.b)}
                </span>
                <span className="ml-auto flex gap-1.5">
                  <button type="button" className={btn} onClick={() => onGo(c.checkT)} title="Pause just after they come apart">
                    Check
                  </button>
                  <button type="button" className={btn} onClick={() => setDone((d) => new Set(d).add(key(c)))}>
                    Looks right
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}
