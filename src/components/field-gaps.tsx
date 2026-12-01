"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { formatTime } from "@/lib/clip-range";

interface Gap {
  start: number;
  end: number;
  proposed: boolean;
}

interface Coverage {
  mappedShare: number;
  gaps: Gap[];
}

/**
 * Where to anchor next: the stretches no accepted anchor reaches, longest first, each with a link to its
 * middle. Reloaded whenever the anchors change (`anchorsKey`).
 */
export function FieldGaps({ filmId, anchorsKey, onGo }: { filmId: string; anchorsKey: string; onGo: (t: number) => void }) {
  const [coverage, setCoverage] = useState<{ key: string; c: Coverage } | null>(null);
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    let stop = false;
    api<Coverage>(`/api/films/${filmId}/tracking/field/gaps`)
      .then((c) => {
        if (!stop) setCoverage({ key: anchorsKey, c });
      })
      .catch((e: unknown) => {
        if (!stop) setError({ key: anchorsKey, message: e instanceof Error ? e.message : "Could not find the gaps" });
      });
    return () => {
      stop = true;
    };
  }, [filmId, anchorsKey]);

  const loading = coverage?.key !== anchorsKey && error?.key !== anchorsKey;
  const c = coverage?.c;
  const byLength = c ? [...c.gaps].sort((a, b) => b.end - b.start - (a.end - a.start)) : [];
  const shown = showAll ? byLength : byLength.slice(0, 6);
  const unmapped = byLength.reduce((s, g) => s + g.end - g.start, 0);

  return (
    <div className="mt-3 border-t border-line pt-2 text-sm">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="font-semibold">Gaps</span>
        <span className="text-xs text-soft">
          {loading
            ? "Finding the stretches with no field lines..."
            : error?.key === anchorsKey
              ? error.message
              : c && c.gaps.length === 0
                ? `${Math.round(c.mappedShare * 100)}% of the film is mapped. No gaps of 5 s or more.`
                : c
                  ? `${Math.round(c.mappedShare * 100)}% of the film is mapped; ${c.gaps.length} stretch${c.gaps.length === 1 ? "" : "es"} (${formatTime(unmapped)}) are not. Anchor a frame in the longest ones, or accept a proposal waiting there.`
                  : null}
        </span>
      </div>
      {shown.length > 0 && (
        <ul className="mt-1 max-h-48 divide-y divide-line overflow-y-auto">
          {shown.map((g) => (
            <li key={g.start} className="flex items-center gap-3 py-1">
              <button
                type="button"
                className="tnum font-mono text-accent underline"
                onClick={() => onGo((g.start + g.end) / 2)}
                title="Go to the middle of this stretch"
              >
                {formatTime(g.start)} - {formatTime(g.end)}
              </button>
              <span className="tnum text-soft">{Math.round(g.end - g.start)} s</span>
              {g.proposed && <span className="text-xs text-accent">proposal waiting</span>}
            </li>
          ))}
        </ul>
      )}
      {byLength.length > 6 && (
        <button type="button" className="mt-1 text-xs text-soft underline" onClick={() => setShowAll((s) => !s)}>
          {showAll ? "Show the 6 longest" : `Show all ${byLength.length}`}
        </button>
      )}
    </div>
  );
}
