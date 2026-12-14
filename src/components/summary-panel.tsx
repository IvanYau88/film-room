"use client";

import { useState } from "react";
import { LocalTime } from "./local-time";
import { formatTime } from "@/lib/clip-range";
import { api } from "@/lib/api";
import type { ClipWithFilm, Player, PlayerSummary, SummaryPoint } from "@/lib/types";
import { PlayIcon } from "@/components/tags";
import { Button } from "@/components/ui/button";

interface Props {
  player: Player;
  clips: ClipWithFilm[];
  initial: PlayerSummary | null;
  /** The coach can write the summary; a player only reads the latest one. */
  canWrite: boolean;
  onCite: (clip: ClipWithFilm) => void;
}

function Section({ title, points, clips, onCite }: { title: string; points: SummaryPoint[]; clips: ClipWithFilm[]; onCite: (c: ClipWithFilm) => void }) {
  if (points.length === 0) return null;
  return (
    <div>
      <h3 className="mb-1.5 text-sm font-semibold">{title}</h3>
      <ul className="space-y-2.5">
        {points.map((p, i) => (
          <li key={i} className="text-[15px] leading-snug">
            {p.text}
            <span className="mt-1 flex flex-wrap gap-1.5">
              {p.clipIds.map((id) => {
                const clip = clips.find((c) => c.id === id);
                if (!clip) return null;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => onCite(clip)}
                    className="tnum inline-flex min-h-8 items-center gap-1.5 rounded-full border border-border bg-muted px-2.5 font-mono text-xs hover:border-primary"
                    title={`${clip.film.title} at ${formatTime(clip.startSec)}`}
                  >
                    <PlayIcon className="size-2.5" />
                    {formatTime(clip.startSec)}
                    <span className="max-w-32 truncate font-sans text-muted-foreground">{clip.film.title}</span>
                  </button>
                );
              })}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function SummaryPanel({ player, clips, initial, canWrite, onCite }: Props) {
  const [summary, setSummary] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stale = summary?.stale ?? false;

  async function summarize() {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ summary: PlayerSummary }>(`/api/players/${player.id}/summary`, { method: "POST", body: {} });
      setSummary(res.summary);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not write the summary");
    } finally {
      setBusy(false);
    }
  }

  const counts = {
    positive: clips.filter((c) => c.tag === "positive").length,
    negative: clips.filter((c) => c.tag === "negative").length,
    coaching: clips.filter((c) => c.tag === "coaching").length,
  };

  const empty = summary && !summary.content.strengths.length && !summary.content.recurringIssues.length && !summary.content.coachingPoints.length;

  return (
    <section aria-labelledby="summary-heading" className="panel rounded-2xl p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="summary-heading" className="text-lg font-semibold tracking-tight">
            Summary
          </h2>
          <p className="text-sm text-muted-foreground">
            Based on {clips.length} {clips.length === 1 ? "clip" : "clips"}: {counts.positive} positive, {counts.negative} negative, {counts.coaching} coaching.
          </p>
        </div>
        {canWrite && (
          <Button variant={summary && !stale ? "outline" : "default"} type="button" onClick={summarize} disabled={busy || clips.length === 0}>
            {busy ? "Reading clips..." : summary ? "Summarize again" : "Summarize"}
          </Button>
        )}
      </div>

      {error && (
        <p role="alert" className="mt-3 rounded-lg bg-negative-bg p-2.5 text-sm text-negative">
          {error}
        </p>
      )}

      {stale && !busy && (
        <p role="status" className="mt-3 rounded-lg bg-coaching-bg p-2.5 text-sm">
          {canWrite
            ? "Clips have changed since this summary was written. Summarize again to bring it up to date."
            : "Your clips have changed since this summary was written."}
        </p>
      )}

      {summary && (
        <div className={`mt-4 space-y-4 ${stale ? "opacity-70" : ""}`}>
          <Section title="Strengths" points={summary.content.strengths} clips={clips} onCite={onCite} />
          <Section title="Recurring issues" points={summary.content.recurringIssues} clips={clips} onCite={onCite} />
          <Section title="Coaching points" points={summary.content.coachingPoints} clips={clips} onCite={onCite} />
          {empty && <p className="text-sm text-muted-foreground">The notes did not support any firm points yet. Add more detail to the clips and try again.</p>}
          <p className="text-xs text-muted-foreground">
            Written from the reviewer&rsquo;s notes only, not the video, by {summary.model} on{" "}
            <LocalTime iso={summary.generatedAt} />.
          </p>
        </div>
      )}
    </section>
  );
}
