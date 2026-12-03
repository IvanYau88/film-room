"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { formatTime } from "@/lib/clip-range";
import { SECTION_KINDS, SECTION_LABELS, sectionOver, type Section, type SectionKind } from "@/lib/sections";
import type { Player } from "@/lib/types";
import { INTO_SHOT_SEC, MIN_SHOT_SEC, nextShotToName, type NamingProgress } from "@/tracking/progress";
import { btnPrimary } from "./ui";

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
  const [data, setData] = useState<NamingProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [only_, setOnly] = useState<SectionKind | "all" | null>(null);
  const names = new Map(roster.map((p) => [p.id, p.name]));

  useEffect(() => {
    let cancelled = false;
    api<NamingProgress>(`/api/films/${filmId}/tracking/progress`)
      .then((d) => !cancelled && setData(d))
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : "Could not read the naming progress"));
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
  // Which section "Next to name" picks from: the coach's choice, else scrim when the film has a scrim section.
  const kinds = SECTION_KINDS.filter((k) => sections.some((s) => s.kind === k));
  const only = only_ !== null && (only_ === "all" || kinds.includes(only_)) ? only_ : kinds.includes("scrim") ? "scrim" : "all";
  const next = nextShotToName(data.shots, 0.8, (s) => only === "all" || sectionOver(sections, s.start, s.end)?.kind === only);
  const unnamed = roster.filter((p) => !data.players.some((x) => x.playerId === p.id));

  return (
    <details data-fold="naming-progress" className="glass rounded-xl p-3 text-sm">
      <summary className="cursor-pointer font-semibold text-ink">
        Naming progress <span className="font-normal text-soft">({pct(data.namedSec, data.trackedSec)}% of tracked time named)</span>
      </summary>
      <div className="mt-2 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          {next !== null ? (
            (() => {
              const shot = data.shots[next]!;
              const at = shot.busiest?.t ?? shot.start + INTO_SHOT_SEC;
              return (
                <button
                  type="button"
                  className={btnPrimary}
                  onClick={() => onGo(at)}
                  title="Pauses where this shot has the most people still unnamed"
                >
                  Next to name: {formatTime(at)}
                  {shot.busiest && ` (${shot.busiest.unnamed} unnamed)`}
                </button>
              );
            })()
          ) : (
            <span className="text-soft">
              No shot of {MIN_SHOT_SEC} s or more {only === "all" ? "" : `in ${SECTION_LABELS[only]} `}is left to name.
            </span>
          )}
          {kinds.length > 0 && (
            <label className="flex items-center gap-1 text-xs text-soft">
              in
              <select
                className="rounded-md border border-line bg-surface-2 px-1 py-0.5 text-ink"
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
          <span className="text-xs text-soft">
            Tracked time counts everyone the tracker kept, so a shot rarely reaches 100%.
          </span>
        </div>

        <ul aria-label="Shots" className="grid grid-cols-[auto_auto_auto_1fr_auto] items-center gap-x-2 gap-y-1 text-xs">
          {data.shots.map((s, k) => {
            const share = pct(s.namedSec, s.trackedSec);
            const short = s.end - s.start < MIN_SHOT_SEC;
            return (
              <li key={k} className={`contents ${short ? "text-soft" : ""}`}>
                <button
                  type="button"
                  className="tnum text-left font-mono text-accent underline"
                  onClick={() => onGo(s.start + INTO_SHOT_SEC)}
                  title="Go to this shot"
                >
                  {formatTime(s.start)}
                </button>
                <span className="tnum text-soft">{formatTime(s.end - s.start)}</span>
                <span className="text-soft">{(() => {
                  const sec = sectionOver(sections, s.start, s.end);
                  return sec ? SECTION_LABELS[sec.kind] : "";
                })()}</span>
                <span className="h-1.5 overflow-hidden rounded-full bg-surface-2" aria-hidden>
                  <span className={`block h-full rounded-full ${k === next ? "bg-coaching" : "bg-accent"}`} style={{ width: `${share}%` }} />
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
              <li key={p.playerId} className="rounded-md border border-line px-1.5 py-1">
                {names.get(p.playerId) ?? "Unknown"} <span className="tnum text-soft">{minutes(p.namedSec)}, {p.shots} shot{p.shots === 1 ? "" : "s"}</span>
              </li>
            ))}
          </ul>
          {unnamed.length > 0 && (
            <p className="mt-1 text-xs text-soft">Not named in this film: {unnamed.map((p) => p.name).join(", ")}.</p>
          )}
        </div>
      </div>
    </details>
  );
}
