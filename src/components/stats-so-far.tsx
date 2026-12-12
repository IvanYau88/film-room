"use client";

import { useEffect, useState } from "react";
import type { FilmSoFar } from "@/auth/viewer";
import { api } from "@/lib/api";
import { filmName } from "@/lib/film-title";
import type { Player } from "@/lib/types";
import type { StatsSoFar } from "@/tracking/stats-so-far";

const share = (pct: number) => (pct > 0 && pct < 1 ? "under 1%" : `${Math.round(pct)}%`);

/** What the numbers are: counted from the names, so they grow as more is named. */
export const soFarNote = (namedPct: number) => `from the names so far (${share(namedPct)} named)`;

/**
 * The film's per-player clips, throws and catches from the names so far (`stats-so-far.ts`), read again
 * whenever a name changes. Coach only.
 */
export function StatsSoFarPanel({ filmId, roster, version }: { filmId: string; roster: Player[]; version: number }) {
  const [data, setData] = useState<StatsSoFar | null>(null);
  const [error, setError] = useState<string | null>(null);
  const names = new Map(roster.map((p) => [p.id, p.name]));

  useEffect(() => {
    let cancelled = false;
    api<StatsSoFar>(`/api/films/${filmId}/tracking/stats-so-far`)
      .then((d) => !cancelled && setData(d))
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : "Could not count the stats"));
    return () => {
      cancelled = true;
    };
  }, [filmId, version]);

  if (error) {
    return (
      <p className="text-sm text-negative" role="alert">
        {error}
      </p>
    );
  }
  if (!data) return null;
  return (
    <details data-fold="stats-so-far" className="glass rounded-xl p-3 text-sm">
      <summary className="cursor-pointer font-semibold text-foreground">
        Stats so far <span className="font-normal text-muted-foreground">{soFarNote(data.namedPct)}</span>
      </summary>
      {data.players.length === 0 ? (
        <p className="mt-2 text-muted-foreground">Nothing named yet. As you name players, their clips, throws and catches show here.</p>
      ) : (
        <>
          <table className="mt-2 w-full text-xs">
            <thead className="text-left text-muted-foreground">
              <tr>
                <th className="py-1 font-medium">Player</th>
                <th className="py-1 text-right font-medium">Clips</th>
                <th className="py-1 text-right font-medium">Throws</th>
                <th className="py-1 text-right font-medium">Catches</th>
              </tr>
            </thead>
            <tbody>
              {data.players.map((p) => (
                <tr key={p.playerId} className="border-t border-border">
                  <td className="py-1">{names.get(p.playerId) ?? "Unknown"}</td>
                  <td className="tnum py-1 text-right">{p.clips}</td>
                  <td className="tnum py-1 text-right">{p.throws}</td>
                  <td className="tnum py-1 text-right">{p.catches}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-xs text-muted-foreground">
            Clips: this film&apos;s saved clips with the player named on screen. Throws and catches: the throws panel&apos;s,
            where the thrower or receiver is named. Unnamed time counts for nobody yet.
          </p>
        </>
      )}
    </details>
  );
}

/** On a player's page, for the coach: their numbers from the names so far in each tracked film. */
export function PlayerSoFar({ films }: { films: FilmSoFar[] }) {
  return (
    <section aria-label="Stats so far" className="glass mb-4 rounded-xl p-3 text-sm">
      <h2 className="font-semibold">Stats so far</h2>
      {films.length === 0 ? (
        <p className="mt-1 text-muted-foreground">Not named in any tracked film yet. Once they are, their clips, throws and catches show here.</p>
      ) : (
        <ul className="mt-1 space-y-1">
          {films.map((f) => (
            <li key={f.film.id} className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-medium">{filmName(f.film.title, f.film.filmedOn).display}</span>
              <span className="tnum">
                {f.clips} clip{f.clips === 1 ? "" : "s"}, {f.throws} throw{f.throws === 1 ? "" : "s"}, {f.catches} catch
                {f.catches === 1 ? "" : "es"}
              </span>
              <span className="text-xs text-muted-foreground">{soFarNote(f.namedPct)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
