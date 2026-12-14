"use client";

import { useState } from "react";
import { useApi } from "@/hooks/use-load";
import { formatTime } from "@/lib/clip-range";
import { SECTION_KINDS, SECTION_LABELS, sectionOver, type Section, type SectionKind } from "@/lib/sections";
import type { Player } from "@/lib/types";
import { INTO_SHOT_SEC, MIN_SHOT_SEC, nextShotToName, type NamingProgress } from "@/tracking/progress";
import { Button } from "@/components/ui/button";

interface Props {
  filmId: string;
  roster: Player[];
  /** Changes whenever names change, so the numbers are read again. */
  version: number;
  /** Practice sections, to show what each shot was. */
  sections?: Section[];
  onGo: (t: number) => void;
}

const pct = (part: number, whole: number) => (whole > 0 ? Math.round((100 * part) / whole) : 0);
const minutes = (sec: number) => `${(sec / 60).toFixed(1)} min`;

/**
 * How much of the film is named: each shot's share of tracked time that has a name, each player's named minutes,
 * and a button to the shot with the most left to name.
 */
export function NamingProgressPanel({ filmId, roster, version, sections = [], onGo }: Props) {
  const { data, error } = useApi<NamingProgress>(`/api/films/${filmId}/tracking/progress`, {
    version,
    failure: "Could not read the naming progress",
    keep: true,
  });
  const [only_, setOnly] = useState<SectionKind | "all" | null>(null);
  const names = new Map(roster.map((p) => [p.id, p.name]));

  if (error) {
    return (
      <p className="text-sm text-negative" role="alert">
        {error}
      </p>
    );
  }
  if (!data) return null;
  // Which section "Next to name" picks from: the coach's choice, else scrim when the film has a scrim section.
  const kinds = SECTION_KINDS.filter((k) => sections.some((s) => s.kind === k));
  const only = only_ !== null && (only_ === "all" || kinds.includes(only_)) ? only_ : kinds.includes("scrim") ? "scrim" : "all";
  const next = nextShotToName(data.shots, 0.8, (s) => only === "all" || sectionOver(sections, s.start, s.end)?.kind === only);
  const unnamed = roster.filter((p) => !data.players.some((x) => x.playerId === p.id));

  return (
    <details data-fold="naming-progress" className="panel rounded-xl p-3 text-sm">
      <summary className="cursor-pointer font-semibold text-foreground">
        Naming progress <span className="font-normal text-muted-foreground">({pct(data.namedSec, data.trackedSec)}% of tracked time named)</span>
      </summary>
      <div className="mt-2 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          {next !== null ? (
            (() => {
              const shot = data.shots[next]!;
              const at = shot.busiest?.t ?? shot.start + INTO_SHOT_SEC;
              return (
                <Button
                  type="button"
                 
                  onClick={() => onGo(at)}
                  title="Pauses where this shot has the most people still unnamed"
                >
                  Next to name: {formatTime(at)}
                  {shot.busiest && ` (${shot.busiest.unnamed} unnamed)`}
                </Button>
              );
            })()
          ) : (
            <span className="text-muted-foreground">
              No shot of {MIN_SHOT_SEC} s or more {only === "all" ? "" : `in ${SECTION_LABELS[only]} `}is left to name.
            </span>
          )}
          {kinds.length > 0 && (
            <label className="flex items-center gap-1 text-xs text-muted-foreground">
              in
              <select
                className="rounded-md border border-border bg-muted px-1 py-0.5 text-foreground"
                value={only}
                onChange={(e) => setOnly(e.target.value as SectionKind | "all")}
                aria-label="Section to name"
              >
                <option value="all">the whole film</option>
                {kinds.map((k) => (
                  <option key={k} value={k}>
                    {SECTION_LABELS[k]}
                  </option>
                ))}
              </select>
            </label>
          )}
          <span className="text-xs text-muted-foreground">
            Tracked time counts everyone the tracker kept, so a shot rarely reaches 100%.
          </span>
        </div>

        <ul aria-label="Shots" className="grid grid-cols-[auto_auto_auto_1fr_auto] items-center gap-x-2 gap-y-1 text-xs">
          {data.shots.map((s, k) => {
            const share = pct(s.namedSec, s.trackedSec);
            const short = s.end - s.start < MIN_SHOT_SEC;
            return (
              <li key={k} className={`contents ${short ? "text-muted-foreground" : ""}`}>
                <button
                  type="button"
                  className="tnum text-left font-mono text-primary underline"
                  onClick={() => onGo(s.start + INTO_SHOT_SEC)}
                  title="Go to this shot"
                >
                  {formatTime(s.start)}
                </button>
                <span className="tnum text-muted-foreground">{formatTime(s.end - s.start)}</span>
                <span className="text-muted-foreground">{(() => {
                  const sec = sectionOver(sections, s.start, s.end);
                  return sec ? SECTION_LABELS[sec.kind] : "";
                })()}</span>
                <span className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
                  <span className={`block h-full rounded-full ${k === next ? "bg-coaching" : "bg-primary"}`} style={{ width: `${share}%` }} />
                </span>
                <span className="tnum">{share}%</span>
              </li>
            );
          })}
        </ul>

        <div>
          <h3 className="text-sm font-semibold">Players</h3>
          <ul className="mt-1 flex flex-wrap gap-1.5 text-xs">
            {data.players.map((p) => (
              <li key={p.playerId} className="rounded-md border border-border px-1.5 py-1">
                {names.get(p.playerId) ?? "Unknown"} <span className="tnum text-muted-foreground">{minutes(p.namedSec)}, {p.shots} shot{p.shots === 1 ? "" : "s"}</span>
              </li>
            ))}
          </ul>
          {unnamed.length > 0 && (
            <p className="mt-1 text-xs text-muted-foreground">Not named in this film: {unnamed.map((p) => p.name).join(", ")}.</p>
          )}
        </div>
      </div>
    </details>
  );
}
