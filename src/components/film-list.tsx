"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api";
import { youtubeThumbnailUrl } from "@/lib/youtube";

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

  const shown = useMemo(() => {
    if (sort === "date") return films;
    return [...films].sort((a, b) => (named[b.id] ?? -1) - (named[a.id] ?? -1));
  }, [films, named, sort]);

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
      <ul className="grid gap-3 sm:grid-cols-2">
        {shown.map((f) => {
          const share = named[f.id];
          return (
            <li key={f.id}>
              <Link href={`/films/${f.id}`} className="glass glass-hover group block overflow-hidden rounded-xl">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={youtubeThumbnailUrl(f.youtubeId)} alt="" className="aspect-video w-full bg-surface-2 object-cover" loading="lazy" />
                <div className="p-3">
                  <p className="line-clamp-2 font-medium leading-snug group-hover:underline">{f.title}</p>
                  <p className="mt-1 text-sm text-soft">
                    {new Date(`${f.filmedOn}T12:00:00`).toLocaleDateString(undefined, { dateStyle: "medium" })}
                    {" - "}
                    {f.clipCount} {f.clipCount === 1 ? "clip" : "clips"}
                    {typeof share === "number" && ` - ${Math.round(share * 100)}% named`}
                  </p>
                </div>
              </Link>
            </li>
          );
        })}
      </ul>
    </>
  );
}
