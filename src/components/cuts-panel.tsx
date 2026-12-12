"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { formatTime } from "@/lib/clip-range";
import type { Cut } from "@/tracking/cuts";
import { formatDistance, formatSpeed, type Units } from "@/lib/units";
import { useUnits } from "./units";
import { Button } from "@/components/ui/button";

export interface CutRow extends Cut {
  playerId: string | null;
}

interface CutsAnswer {
  mappedShare: number;
  discTracked: boolean;
  cuts: CutRow[];
}

export interface CutDraft {
  startSec: number;
  endSec: number;
  note: string;
  playerIds: string[];
}

interface Props {
  filmId: string;
  /** The shot being watched, YouTube seconds. */
  shot: { start: number; end: number } | null;
  names: ReadonlyMap<string, string>;
  onGo: (t: number) => void;
  onDraft: (draft: CutDraft) => Promise<void>;
}

/** A clip starts this long before a cut, to show the set-up, and ends this long after. */
const LEAD_SEC = 2;
const TAIL_SEC = 1.5;
/** The server reads at most this much at once (`.../tracking/cuts`). */
const MAX_WINDOW_SEC = 300;

/** A cut's timing grade in a few words, or null when it has none. */
export function timingLabel(c: Pick<Cut, "timing">): string | null {
  const t = c.timing;
  if (!t) return null;
  if (t.grade === "on-time") return "on time";
  return `${t.grade === "late" ? "late" : "early"}: ${Math.abs(t.bestShiftSec).toFixed(1)} s ${t.grade === "late" ? "sooner" : "later"} was more open`;
}

/** What a cut did, in words: speed, distance and the room it made, in the coach's units. */
export function cutSummary(c: Cut, units: Units = "us"): string {
  const parts = [formatSpeed(c.peakSpeedMs, units, 0, "km/h"), formatDistance(c.distanceM, units)];
  if (c.separationStartM !== null && c.separationEndM !== null) {
    const gain = c.separationEndM - c.separationStartM;
    parts.push(`${gain >= 0 ? "got" : "lost"} ${formatDistance(Math.abs(gain), units, 1)} from the nearest defender`);
  }
  const timing = c.timing === undefined ? null : timingLabel(c);
  if (timing) parts.push(timing);
  return parts.join(", ");
}

/**
 * The cuts in the shot being watched (`src/tracking/cuts.ts`): who broke into a run, when, how fast and how much
 * room it made. A row can be drafted as a pending clip for that player; nothing is drafted on its own.
 */
export function CutsPanel({ filmId, shot, names, onGo, onDraft }: Props) {
  const [units] = useUnits();
  const [answer, setAnswer] = useState<CutsAnswer | null>(null);
  const [forShot, setForShot] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drafted, setDrafted] = useState<Set<string>>(new Set());

  const find = async () => {
    if (!shot) return;
    setBusy(true);
    setError(null);
    try {
      const to = Math.min(shot.end, shot.start + MAX_WINDOW_SEC);
      setAnswer(await api<CutsAnswer>(`/api/films/${filmId}/tracking/cuts?from=${shot.start}&to=${to}`));
      setForShot(shot.start);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not look for cuts");
    } finally {
      setBusy(false);
    }
  };

  const draft = async (c: CutRow) => {
    if (!c.playerId) return;
    setBusy(true);
    try {
      await onDraft({
        startSec: Math.max(0, c.startT - LEAD_SEC),
        endSec: c.endT + TAIL_SEC,
        note: `Cut by ${names.get(c.playerId) ?? "player"}: ${cutSummary(c, units)}`,
        playerIds: [c.playerId],
      });
      setDrafted((d) => new Set(d).add(`${c.trackId}:${c.startT}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not draft the clip");
    } finally {
      setBusy(false);
    }
  };

  const stale = answer !== null && forShot !== shot?.start;
  const cuts = answer && !stale ? answer.cuts : [];

  return (
    <details data-fold="cuts" className="panel rounded-xl p-3 text-sm">
      <summary className="cursor-pointer font-semibold text-foreground">Cuts</summary>
      <div className="mt-2 space-y-2">
        <p className="text-xs text-muted-foreground">
          A cut is a player without the disc bursting into a run ({units === "us" ? "4.4 yd/s²" : "4 m/s²"} or more, not braking). Found on the field map,
          so the shot needs a field anchor. Some will be drills or chasing the disc: draft only the ones worth showing. Each is timed against the same
          cut up to a second earlier or later: &quot;late&quot; means going sooner would have left them more open, &quot;early&quot; going later.
        </p>
        <Button variant="outline" type="button" disabled={busy || !shot} onClick={() => void find()}>
          {shot ? `Find cuts in this shot (${formatTime(shot.start)})` : "Play a shot to look for cuts"}
        </Button>
        {error && (
          <p className="text-negative" role="alert">
            {error}
          </p>
        )}
        {answer && !stale && answer.mappedShare < 0.5 && (
          <p className="text-muted-foreground">This shot is mostly not on the field map. Anchor it in the Field panel, then look again.</p>
        )}
        {answer && !stale && !answer.discTracked && (
          <p className="text-xs text-muted-foreground">This tracking has no disc, so a run by whoever has the disc can show up as a cut.</p>
        )}
        {answer && !stale && answer.mappedShare >= 0.5 && cuts.length === 0 && <p className="text-muted-foreground">No cuts found in this shot.</p>}
        {cuts.length > 0 && (
          <ul className="space-y-1.5" aria-label="Cuts">
            {cuts.map((c) => {
              const key = `${c.trackId}:${c.startT}`;
              return (
                <li key={key} className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-2">
                  <button type="button" className="tnum font-mono text-primary underline" onClick={() => onGo(c.startT - LEAD_SEC)}>
                    {formatTime(c.startT)}
                  </button>
                  <span className="font-medium">{c.playerId ? (names.get(c.playerId) ?? "Unknown") : `Unnamed (track ${c.trackId})`}</span>
                  <span className="text-xs text-muted-foreground">{cutSummary(c, units)}</span>
                  <span className="ml-auto">
                    {drafted.has(key) ? (
                      <span className="text-xs text-muted-foreground">Drafted</span>
                    ) : (
                      <Button variant="outline"
                        type="button"
                       
                        disabled={busy || !c.playerId}
                        title={c.playerId ? "Draft a pending clip of this cut for the player" : "Name this track first"}
                        onClick={() => void draft(c)}
                      >
                        Draft clip
                      </Button>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </details>
  );
}
