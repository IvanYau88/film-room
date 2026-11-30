"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { AnchorPoint, FieldId, Landmark, PitchSize, Vec2 } from "@/tracking/field";
import type { AnchorTrace, FeatureId } from "@/tracking/field-fit";
import { contentRect } from "@/tracking/overlay";
import type { TrackingRunInfo } from "@/tracking/types";

export interface AnchorDraft {
  /** YouTube time of the paused frame being anchored. */
  t: number;
  field: FieldId;
  /** Soccer pitch size the coach typed; unset means measure it from the clicks. */
  size?: PitchSize | null;
  points: AnchorPoint[];
  /** The mark the next click places. */
  next: Landmark["id"] | null;
  /** Painted lines and curves traced so far (a few clicks along each). */
  traces: AnchorTrace[];
  /** The line or curve the next click adds to, instead of a mark. */
  tracing: FeatureId | null;
}

interface View {
  mapped: boolean;
  carrySec?: number;
  lines?: [Vec2, Vec2][];
}

interface Props {
  filmId: string;
  run: TrackingRunInfo;
  nowSec: number;
  paused: boolean;
  /** Draw the field lines where the mapping puts them, to check it against the painted lines. */
  showLines: boolean;
  /** Bumped when anchors change. */
  version: number;
  /** A proposed anchor to show the lines of, at its own frame (venue matching). */
  preview?: { id: string; t: number } | null;
  draft: AnchorDraft | null;
  landmarkLabels: Map<string, string>;
  onClick: (at: Vec2) => void;
}

/** Field lines over the paused video, and the marks being clicked while anchoring a frame (coach-only). */
export function FieldOverlay({ filmId, run, nowSec, paused, showLines, version, preview, draft, landmarkLabels, onClick }: Props) {
  const [view, setView] = useState<{ key: string; view: View } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // One fetch per paused moment (to the tenth of a second).
  const at = Math.round(nowSec * 10) / 10;
  // A proposal's own lines only on its frame; anywhere else, the accepted anchors as usual.
  const only = preview && Math.abs(preview.t - nowSec) < 0.5 ? preview.id : null;
  const key = `${version}@${at}${only ? `#${only}` : ""}`;
  const want = paused && showLines && !draft;

  useEffect(() => {
    if (!want || view?.key === key) return;
    const ctrl = new AbortController();
    api<View>(`/api/films/${filmId}/tracking/field/view?at=${at}${only ? `&anchor=${only}` : ""}`, { signal: ctrl.signal })
      .then((v) => {
        setError(null);
        setView({ key, view: v });
      })
      .catch((e: unknown) => {
        if (!ctrl.signal.aborted) setError(e instanceof Error ? e.message : "Could not load the field");
      });
    return () => ctrl.abort();
  }, [want, key, at, filmId, view?.key, only]);

  if (!paused || (!showLines && !draft)) return null;
  const rect = contentRect(run.width, run.height);
  const shown = !draft && view?.key === key ? view.view : null;

  const place = (e: React.MouseEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - box.left) / box.width;
    const y = (e.clientY - box.top) / box.height;
    if (x >= 0 && x <= 1 && y >= 0 && y <= 1) onClick([x, y]);
  };

  return (
    <div className={`absolute inset-0 ${draft ? "" : "pointer-events-none"}`} aria-label="Field">
      {(error || (shown && !shown.mapped) || draft) && (
        <p className="absolute left-2 top-2 z-10 rounded bg-black/70 px-2 py-1 text-xs text-white" role="status">
          {draft
            ? draft.tracing
              ? `Click along: ${landmarkLabels.get(draft.tracing) ?? draft.tracing} (any points on it)`
              : draft.next
                ? `Click: ${landmarkLabels.get(draft.next) ?? draft.next}`
                : "Pick a field mark or a line in the panel, then click it on the video"
            : (error ?? "No field mapping here: anchor this frame")}
        </p>
      )}
      {shown?.mapped && shown.carrySec !== undefined && shown.carrySec > 0 && (
        <p className="absolute right-2 top-2 z-10 rounded bg-black/60 px-2 py-1 text-xs text-white">
          {Math.round(shown.carrySec)} s from the anchor: lines off the paint mean anchor again
        </p>
      )}
      <div
        className={`absolute ${draft ? "cursor-crosshair" : ""}`}
        style={{ left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.w * 100}%`, height: `${rect.h * 100}%` }}
        onClick={draft ? place : undefined}
      >
        {shown?.lines && (
          <svg className="absolute inset-0 size-full overflow-hidden" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden>
            {shown.lines.map(([a, b], k) => (
              <line
                key={k}
                x1={a[0]}
                y1={a[1]}
                x2={b[0]}
                y2={b[1]}
                stroke="rgb(56 189 248 / 0.9)"
                strokeWidth={2}
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </svg>
        )}
        {draft?.traces.flatMap((tr) =>
          tr.image.map((p, k) => (
            <span
              key={`${tr.feature}-${k}`}
              className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2"
              style={{ left: `${p[0] * 100}%`, top: `${p[1] * 100}%` }}
            >
              <span className={`block size-2 rounded-full border border-black ${tr.feature === draft.tracing ? "bg-amber-300" : "bg-amber-500"}`} />
              {k === 0 && (
                <span className="absolute left-3 top-[-4px] whitespace-nowrap rounded bg-black/70 px-1 text-[11px] text-white">
                  {landmarkLabels.get(tr.feature) ?? tr.feature}
                </span>
              )}
            </span>
          )),
        )}
        {draft?.points.map((p) => (
          <span
            key={p.landmark}
            className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2"
            style={{ left: `${p.image[0] * 100}%`, top: `${p.image[1] * 100}%` }}
          >
            <span className="block size-3 rounded-full border-2 border-black bg-sky-400" />
            <span className="absolute left-3 top-[-4px] whitespace-nowrap rounded bg-black/70 px-1 text-[11px] text-white">{p.landmark}</span>
          </span>
        ))}
      </div>
    </div>
  );
}
