"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useLoad } from "@/hooks/use-load";
import { api } from "@/lib/api";
import { filmName } from "@/lib/film-title";
import { field } from "./ui";

export interface FilmCard {
  id: string;
  title: string;
  youtubeId: string;
  filmedOn: string;
  clipCount: number;
  /** Drafts (pending clips) waiting for the coach to accept or delete. */
  pendingCount: number;
}

/** Show the search box from this many films. */
export const SEARCH_FROM = 6;

/** Whether a film matches what the coach typed: every word in its title or its shown date ("nov 9", "monday"). */
export function filmMatches(f: { title: string; name: { playedOn: string } }, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const day = new Date(`${f.name.playedOn}T12:00:00Z`);
  const text = [
    f.title,
    f.name.playedOn,
    day.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }),
    day.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }),
  ]
    .join(" ")
    .toLowerCase()
    .replace(/,/g, "");
  return words.every((w) => text.includes(w));
}

/** No clips and no drafts: nobody has reviewed this film yet. */
export function unreviewed(f: { clipCount: number; pendingCount: number }): boolean {
  return f.clipCount === 0 && f.pendingCount === 0;
}

/** The same order with the unreviewed films moved to the front (a stable sort keeps the rest as they were). */
export function unreviewedFirst<F extends { clipCount: number; pendingCount: number }>(films: F[]): F[] {
  return [...films].sort((a, b) => Number(unreviewed(b)) - Number(unreviewed(a)));
}

const NO_SHARES: Record<string, number | null> = {};

type Sort = "date" | "named";
const SORT_KEY = "film-room:film-sort";

/**
 * The films, newest first or by how much of each is named. The share named comes from each film's naming
 * progress (`.../tracking/progress`), loaded after the page; films without tracking go last.
 */
export function FilmList({ films, tracking }: { films: FilmCard[]; tracking: boolean }) {
  const [sort, setSort] = useState<Sort>("date");
  // Each film's share named (null where it could not be read), read together so the list can sort by it.
  const progress = useLoad(
    tracking ? films.map((f) => f.id).join(",") : null,
    async () =>
      Object.fromEntries(
        await Promise.all(
          films.map(async (f) => {
            try {
              const p = await api<{ namedSec: number; trackedSec: number }>(`/api/films/${f.id}/tracking/progress`);
              return [f.id, p.trackedSec > 0 ? p.namedSec / p.trackedSec : 0] as const;
            } catch {
              return [f.id, null] as const;
            }
          }),
        ),
      ),
    { keep: true },
  );
  const named: Record<string, number | null> = progress.data ?? NO_SHARES;
  const [query, setQuery] = useState("");
  const [newFirst, setNewFirst] = useState(false);
  const unreviewedCount = films.filter(unreviewed).length;
  const toReview = films.reduce((sum, f) => sum + (f.pendingCount > 0 ? 1 : 0), 0);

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

  const dated = useMemo(() => films.map((f) => ({ ...f, name: filmName(f.title, f.filmedOn) })), [films]);
  const shown = useMemo(() => {
    const found = dated.filter((f) => filmMatches(f, query));
    if (sort === "date") found.sort((a, b) => b.name.playedOn.localeCompare(a.name.playedOn));
    else found.sort((a, b) => (named[b.id] ?? -1) - (named[a.id] ?? -1));
    return newFirst ? unreviewedFirst(found) : found;
  }, [dated, named, sort, query, newFirst]);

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
        {unreviewedCount > 0 && films.length > 1 && (
          <button
            type="button"
            aria-pressed={newFirst}
            onClick={() => setNewFirst(!newFirst)}
            className={`ml-auto rounded-lg border px-2.5 py-1 text-sm font-medium transition-colors ${newFirst ? "border-accent bg-accent text-accent-ink" : "border-line text-soft hover:text-ink"}`}
          >
            Not reviewed first ({unreviewedCount})
          </button>
        )}
        {tracking && (
          <div className="flex items-center gap-1 rounded-lg border border-line p-0.5" role="group" aria-label="Sort films by">
            {toggle("date", "Date")}
            {toggle("named", "% named")}
          </div>
        )}
      </div>
      {(toReview > 0 || films.length >= SEARCH_FROM) && (
        <div className="mb-3 flex flex-wrap items-center gap-3">
          {films.length >= SEARCH_FROM && (
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search films by title or date"
              aria-label="Search films"
              className={`${field} min-w-0 flex-1`}
            />
          )}
          {toReview > 0 && (
            <p className="text-sm text-coaching" data-to-review>
              {toReview} {toReview === 1 ? "film has" : "films have"} drafts to review
            </p>
          )}
        </div>
      )}
      {query && shown.length === 0 && <p className="empty rounded-xl p-5 text-soft">No films match “{query}”.</p>}
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {shown.map((f) => {
          const share = named[f.id];
          const day = new Date(`${f.name.playedOn}T12:00:00Z`);
          const month = day.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
          const weekday = day.toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
          return (
            <li key={f.id}>
              <Link href={`/films/${f.id}`} className="panel panel-link group flex h-full items-stretch gap-4 rounded-xl p-4">
                <div className="flex w-14 shrink-0 flex-col items-center justify-center rounded-lg border border-line bg-surface-2 py-2 leading-none">
                  <span className="text-xs font-medium text-soft">{month}</span>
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
                    <span className="whitespace-nowrap">
                      {f.clipCount} {f.clipCount === 1 ? "clip" : "clips"}
                    </span>
                  </p>
                  {unreviewed(f) && (
                    <p className="mt-0.5 text-xs font-medium text-accent" data-unreviewed>
                      Not reviewed yet
                    </p>
                  )}
                  {f.pendingCount > 0 && (
                    <p className="mt-0.5 text-xs font-medium text-coaching" data-pending>
                      {f.pendingCount} {f.pendingCount === 1 ? "draft" : "drafts"} to review
                    </p>
                  )}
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
