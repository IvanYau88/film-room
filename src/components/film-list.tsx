"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api";
import { filmName } from "@/lib/film-title";

export interface FilmCard {
  id: string;
  title: string;
  youtubeId: string;
  filmedOn: string;
  clipCount: number;
}

type Sort = "date" | "named";
const SORT_KEY = "film-room:film-sort";

/**
 * The films, newest first or by how much of each is named. The share named comes from each film's naming
 * progress (`.../tracking/progress`), loaded after the page; films without tracking go last.
 */
export function FilmList({ films, tracking }: { films: FilmCard[]; tracking: boolean }) {
  const [sort, setSort] = useState<Sort>("date");
  const [named, setNamed] = useState<Record<string, number | null>>({});

  // The saved choice is read after the first render, which the server made with the default.
  useEffect(() => {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(SORT_KEY);
    } catch {
      // Storage can be unavailable; the default order is fine.
    }
    if (saved === "date" || saved === "named") {
      const s: Sort = saved;
      void Promise.resolve().then(() => setSort(s));
    }
  }, []);
  const choose = (s: Sort) => {
    setSort(s);
    try {
      localStorage.setItem(SORT_KEY, s);
    } catch {
      // As above.
    }
  };

  useEffect(() => {
    if (!tracking) return;
    let live = true;
    for (const f of films) {
      api<{ namedSec: number; trackedSec: number }>(`/api/films/${f.id}/tracking/progress`)
        .then((p) => live && setNamed((n) => ({ ...n, [f.id]: p.trackedSec > 0 ? p.namedSec / p.trackedSec : 0 })))
        .catch(() => live && setNamed((n) => ({ ...n, [f.id]: null })));
    }
    return () => {
      live = false;
    };
  }, [films, tracking]);

  const dated = useMemo(() => films.map((f) => ({ ...f, name: filmName(f.title, f.filmedOn) })), [films]);
  const shown = useMemo(() => {
    if (sort === "date") return [...dated].sort((a, b) => b.name.playedOn.localeCompare(a.name.playedOn));
    return [...dated].sort((a, b) => (named[b.id] ?? -1) - (named[a.id] ?? -1));
  }, [dated, named, sort]);

  const toggle = (s: Sort, label: string) => (
    <button
      type="button"
      aria-pressed={sort === s}
      onClick={() => choose(s)}
      className={`rounded-md px-2.5 py-1 text-sm font-medium transition-colors ${
        sort === s ? "bg-accent text-accent-ink" : "text-soft hover:text-ink"
      }`}
    >
      {label}
    </button>
  );

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 id="films-heading" className="text-lg font-semibold tracking-tight">
          Films
        </h2>
        {tracking && (
          <div className="flex items-center gap-1 rounded-lg border border-line p-0.5" role="group" aria-label="Sort films by">
            {toggle("date", "Date")}
            {toggle("named", "% named")}
          </div>
        )}
      </div>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {shown.map((f) => {
          const share = named[f.id];
          const day = new Date(`${f.name.playedOn}T12:00:00Z`);
          const month = day.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
          const weekday = day.toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
          return (
            <li key={f.id}>
              <Link href={`/films/${f.id}`} className="glass glass-hover group flex items-stretch gap-4 rounded-xl p-4">
                <div className="flex w-14 shrink-0 flex-col items-center justify-center rounded-lg border border-line bg-surface-2 py-2 leading-none">
                  <span className="text-xs font-medium uppercase tracking-wide text-soft">{month}</span>
                  <span className="tnum mt-1 text-2xl font-semibold">{day.getUTCDate()}</span>
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium leading-snug group-hover:underline">
                    {f.name.fromTitle ? f.name.kind : f.title}
                  </p>
                  <p className="mt-0.5 text-sm text-soft">
                    {weekday}
                    {f.name.fromTitle ? "" : `, ${month} ${day.getUTCDate()}`}
                    {" · "}
                    {f.clipCount} {f.clipCount === 1 ? "clip" : "clips"}
                  </p>
                  {tracking && (
                    <div className="mt-2 flex items-center gap-2 text-xs text-soft" title="Share of tracked player time with a confirmed name">
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-2">
                        <div className="h-full rounded-full bg-accent" style={{ width: `${Math.round((share ?? 0) * 100)}%` }} />
                      </div>
                      <span className="tnum shrink-0 whitespace-nowrap text-right">
                        {typeof share === "number" ? `${Math.round(share * 100)}% named` : share === null ? "no tracking" : ""}
                      </span>
                    </div>
                  )}
                </div>
              </Link>
            </li>
          );
        })}
      </ul>
    </>
  );
}
