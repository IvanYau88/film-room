"use client";

import Link from "next/link";
import { useState } from "react";
import { nameMatches, orderTeam, TEAM_ORDERS, TEAM_SEARCH_FROM, type TeamOrder } from "@/lib/team-order";
import { CLIP_TAGS, TAG_LABELS, type ClipMix } from "@/lib/types";
import { needsPositive } from "@/lib/feedback-balance";
import { storedSetting, useStoredSetting } from "./stored-setting";
import { TAG_STYLES } from "@/components/tags";
import { Input } from "@/components/ui/input";
import { segmentGroupClass, segmentItemClass } from "@/components/ui/segmented";

const ORDER_LABELS: Record<TeamOrder, string> = { name: "Name", most: "Most clips", oldest: "Longest without" };

const teamOrder = storedSetting<TeamOrder>(
  "film-room:team-order",
  (raw) => (TEAM_ORDERS.includes(raw as TeamOrder) ? (raw as TeamOrder) : "name"),
  (v) => (v === "name" ? null : v),
);

/** "Nov 9" for a film date (YYYY-MM-DD), read as a calendar day so the time zone cannot shift it. */
function shortDate(day: string): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

/**
 * The team's players as cards: their accepted clips by kind (a bar in the clip colours) and the latest film
 * they have one in, ordered by name, most clips, or longest without a clip (who has had no feedback lately).
 */
export function TeamGrid({ players, mix }: { players: { id: string; name: string; slug: string }[]; mix: Record<string, ClipMix> }) {
  const [order, setOrder] = useStoredSetting(teamOrder, "name");
  const [query, setQuery] = useState("");
  const shown = orderTeam(players, mix, order).filter((p) => nameMatches(p.name, query));
  if (players.length === 0) {
    return (
      <p className="empty mb-6 rounded-xl p-5 text-muted-foreground">
        No players yet.{" "}
        <Link href="/roster" className="underline underline-offset-2 hover:text-foreground">
          Add your roster
        </Link>{" "}
        to tag clips by name and give each player their own page.
      </p>
    );
  }
  return (
    <>
      <div className="mb-2 flex flex-wrap items-center justify-end gap-2">
        {players.length >= TEAM_SEARCH_FROM && (
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Find a player"
            aria-label="Find a player"
            className="min-w-48 flex-1"
          />
        )}
        <div className={segmentGroupClass} role="group" aria-label="Order players by">
          {TEAM_ORDERS.map((o) => (
            <button
              key={o}
              type="button"
              aria-pressed={order === o}
              onClick={() => setOrder(o)}
              className={segmentItemClass(order === o)}
            >
              {ORDER_LABELS[o]}
            </button>
          ))}
        </div>
      </div>
      {query && shown.length === 0 && <p className="empty rounded-xl p-5 text-muted-foreground">No players match “{query}”.</p>}
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
        {shown.map((p) => {
          const m = mix[p.id];
          const n = m?.total ?? 0;
          return (
            <li key={p.id}>
              <Link href={`/players/${p.slug}`} className="flex min-h-16 flex-col justify-center gap-1 panel panel-link rounded-xl px-3.5 py-2.5">
                <span className="text-lg font-semibold tracking-tight">{p.name}</span>
                <span className={`text-sm ${n ? "text-muted-foreground" : "text-muted-foreground/70"}`}>
                  {n} {n === 1 ? "clip" : "clips"}
                  {m?.lastFilmedOn && <span className="text-muted-foreground/80"> · last {shortDate(m.lastFilmedOn)}</span>}
                </span>
                {m && n > 0 && (
                  <span
                    className="flex h-1.5 overflow-hidden rounded-full bg-muted"
                    role="img"
                    aria-label={CLIP_TAGS.map((t) => `${m[t]} ${TAG_LABELS[t].toLowerCase()}`).join(", ")}
                    data-clip-mix
                  >
                    {CLIP_TAGS.map((t) => (m[t] ? <span key={t} className={TAG_STYLES[t].fill} style={{ width: `${(m[t] / n) * 100}%` }} /> : null))}
                  </span>
                )}
                {needsPositive(m) && (
                  <span className="text-xs text-coaching" data-needs-positive title="Every clip so far is a correction: a positive one helps it land">
                    No positive clips yet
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
