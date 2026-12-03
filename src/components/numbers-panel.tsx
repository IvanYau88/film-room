"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { Player } from "@/lib/types";
import type { NumberSummary } from "@/tracking/numbers";
import { btn } from "./ui";

interface Props {
  filmId: string;
  roster: Player[];
  /** Changes when names change: the counts are read again. */
  version: number;
  /** Open "Find all" for the player, where the number tracks come first. */
  onFindAll: (playerId: string) => void;
}

interface NumbersInfo {
  hasReads: boolean;
  numbered: number;
  players: NumberSummary[];
}

/** Stays under the site's 4.5 MB request cap. */
const MAX_READS_BYTES = 4 * 1024 * 1024;

const minutes = (sec: number) => (sec >= 60 ? `${(sec / 60).toFixed(1)} min` : `${Math.round(sec)} s`);

/**
 * "Name by number": the players whose jersey number was read on unnamed tracks (`src/tracking/numbers.ts`).
 * Each opens the player's "Find all", where those tracks are listed first with how often the number was
 * read; the coach accepts them there. Shown only when the film's tracking has number reads.
 */
export function NumbersPanel({ filmId, roster, version, onFindAll }: Props) {
  const [info, setInfo] = useState<NumbersInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(0);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    api<NumbersInfo>(`/api/films/${filmId}/tracking/numbers`)
      .then((r) => !stale && setInfo(r))
      .catch((e: unknown) => !stale && setError(e instanceof Error ? e.message : "Could not read the numbers"));
    return () => {
      stale = true;
    };
  }, [filmId, version, loaded]);

  /** A number reads file (`scripts/number-votes.ts`): replaces the reads added to this film before. */
  async function loadReads(file: File) {
    setNote(null);
    if (file.size > MAX_READS_BYTES) return setNote("That file is over 4 MB. Make it from fewer reads.");
    try {
      const votes = JSON.parse(await file.text()) as unknown;
      const { tracks } = await api<{ tracks: number }>(`/api/films/${filmId}/tracking/numbers`, {
        method: "PUT",
        body: { votes, replace: true },
      });
      setNote(`Number reads added on ${tracks} ${tracks === 1 ? "track" : "tracks"}.`);
      setLoaded((n) => n + 1);
    } catch (e) {
      setNote(e instanceof SyntaxError ? "That is not a number reads file." : e instanceof Error ? e.message : "Could not add the reads");
    }
  }
  const readsInput = (
    <div className="flex flex-wrap items-center gap-2 text-xs text-soft">
      <label className={`${btn} cursor-pointer whitespace-nowrap`}>
        {info?.hasReads ? "Replace number reads" : "Add number reads"}
        <input
          type="file"
          accept=".json,application/json"
          aria-label="Number reads file"
          className="sr-only"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void loadReads(f);
          }}
        />
      </label>
      {note && <span role="status">{note}</span>}
    </div>
  );

  if (error) return <p className="text-xs text-negative">{error}</p>;
  if (!info) return null;
  if (!info.hasReads)
    return (
      <details data-fold="numbers" className="glass rounded-xl p-3 text-sm">
        <summary className="cursor-pointer font-semibold text-ink">Name by number</summary>
        <div className="mt-2 space-y-2">
          <p className="text-xs text-soft">No jersey numbers were read on this film yet.</p>
          {readsInput}
        </div>
      </details>
    );
  const names = new Map(roster.map((p) => [p.id, p.name]));
  const total = info.players.reduce((s, p) => s + p.tracks, 0);

  return (
    <details data-fold="numbers" className="glass rounded-xl p-3 text-sm" open={total > 0}>
      <summary className="cursor-pointer font-semibold text-ink">
        Name by number{total > 0 && <span className="font-normal text-soft"> ({total} {total === 1 ? "track" : "tracks"})</span>}
      </summary>
      <div className="mt-2 space-y-2">
        {info.numbered === 0 ? (
          <p className="text-xs text-soft">
            Jersey numbers were read on this film. Add your players&rsquo; numbers on the Team page to get names from them.
          </p>
        ) : info.players.length === 0 ? (
          <p className="text-xs text-soft">Every track showing a roster number is named.</p>
        ) : (
          <>
            <p className="text-xs text-soft">
              Tracks where a player&rsquo;s number was read on their back. Check them in Find all, then accept; nothing is
              named until you do.
            </p>
            <ul className="space-y-1.5" aria-label="Players by number">
              {info.players.map((p) => (
                <li key={p.playerId} className="flex flex-wrap items-center gap-2">
                  <span className="min-w-10 font-semibold tabular-nums">#{p.number}</span>
                  <span className="min-w-0 flex-1 truncate">{names.get(p.playerId) ?? "Unknown"}</span>
                  <span className="text-xs text-soft">
                    {p.tracks} {p.tracks === 1 ? "track" : "tracks"}, {minutes(p.seconds)}
                    {p.ambiguous > 0 && `, ${p.ambiguous} unsure`}
                  </span>
                  <button type="button" className={btn} onClick={() => onFindAll(p.playerId)}>
                    Check
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        {readsInput}
      </div>
    </details>
  );
}
