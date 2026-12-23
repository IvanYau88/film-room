"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useLoad } from "@/hooks/use-load";
import { api } from "@/lib/api";
import { filmName } from "@/lib/film-title";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { segmentGroupClass, segmentItemClass } from "@/components/ui/segmented";
import { cn } from "@/lib/utils";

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
      className={segmentItemClass(sort === s)}
    >
      {label}
    </button>
  );

  // The columns of the list from tablets up; on a phone each film stacks beside its picture.
  const columns = tracking ? "md:grid-cols-[7rem_minmax(0,1fr)_8rem_4rem_10rem_11rem]" : "md:grid-cols-[7rem_minmax(0,1fr)_8rem_4rem_10rem]";

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {tracking && (
          <div className={segmentGroupClass} role="group" aria-label="Sort films by">
            {toggle("date", "Date")}
            {toggle("named", "% named")}
          </div>
        )}
        {films.length >= SEARCH_FROM && (
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by title or date"
            aria-label="Search films"
            className="w-auto min-w-0 flex-1 sm:max-w-60"
          />
        )}
        {unreviewedCount > 0 && films.length > 1 && (
          <Button variant={newFirst ? "default" : "outline"} type="button" aria-pressed={newFirst} onClick={() => setNewFirst(!newFirst)}>
            Not reviewed first ({unreviewedCount})
          </Button>
        )}
        {toReview > 0 && (
          <p className="text-sm font-medium text-coaching sm:ml-auto" data-to-review>
            {toReview} {toReview === 1 ? "film has" : "films have"} drafts to review
          </p>
        )}
      </div>
      {query && shown.length === 0 && <p className="empty rounded-lg p-5 text-muted-foreground">No films match “{query}”.</p>}
      {shown.length > 0 && (
        <div aria-hidden className={cn("hidden gap-x-4 px-2 pb-2 text-[0.8125rem] text-muted-foreground md:grid", columns)}>
          <span className="col-span-2">Film</span>
          <span>Date</span>
          <span className="text-right">Clips</span>
          <span className="pl-4">To review</span>
          {tracking && <span>Players named</span>}
        </div>
      )}
      <ul>
        {shown.map((f) => {
          const share = named[f.id];
          const day = new Date(`${f.name.playedOn}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
          return (
            <li key={f.id} className="border-t border-border last:border-b">
              <Link
                href={`/films/${f.id}`}
                className={cn(
                  "group grid grid-cols-[7rem_minmax(0,1fr)] items-center gap-x-4 px-2 py-2 text-[0.8125rem] text-muted-foreground transition-colors hover:bg-muted max-md:py-3",
                  columns,
                )}
              >
                {/* The film's own YouTube still; a plain tile where YouTube has none. */}
                <span
                  aria-hidden
                  className="aspect-video w-28 rounded-md bg-muted bg-cover bg-center max-md:row-span-4 max-md:self-start"
                  style={{ backgroundImage: `url(https://i.ytimg.com/vi/${f.youtubeId}/mqdefault.jpg)` }}
                />
                <span className="truncate text-sm font-medium text-foreground group-hover:underline">{f.name.fromTitle ? f.name.kind : f.title}</span>
                <span>{day}</span>
                <span className="tnum md:text-right">
                  {f.clipCount} <span className="md:sr-only">{f.clipCount === 1 ? "clip" : "clips"}</span>
                </span>
                <span className="font-medium md:pl-4">
                  {f.pendingCount > 0 && (
                    <span className="text-coaching" data-pending>
                      {f.pendingCount} {f.pendingCount === 1 ? "draft" : "drafts"} to review
                    </span>
                  )}
                  {unreviewed(f) && (
                    <span className="text-foreground" data-unreviewed>
                      Not reviewed yet
                    </span>
                  )}
                </span>
                {tracking && (
                  <span className="flex items-center gap-2 max-md:col-start-2" title="Share of tracked player time with a confirmed name">
                    {typeof share === "number" && (
                      <span className="h-1 w-16 overflow-hidden rounded-full bg-foreground/15">
                        <span className="block h-full rounded-full bg-foreground" style={{ width: `${Math.round(share * 100)}%` }} />
                      </span>
                    )}
                    <span className="tnum whitespace-nowrap">
                      {typeof share === "number" ? `${Math.round(share * 100)}% named` : share === null ? "Not tracked" : ""}
                    </span>
                  </span>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </>
  );
}
