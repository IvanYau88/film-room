"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { api } from "@/lib/api";
import { PlaybackClock } from "@/lib/playback-clock";
import type { AnchorPoint, FieldId, Landmark, PitchSize, Vec2 } from "@/tracking/field";
import { frameIndexAt, linesAt, type LiveMappings } from "@/tracking/field-live";
import type { AnchorTrace, FeatureId } from "@/tracking/field-fit";
import { contentRect } from "@/tracking/overlay";
import type { TrackingRunInfo } from "@/tracking/types";
import type { PlayerHandle } from "./youtube-player";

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
  /** The saved anchor this one replaces when saved (Edit on an anchor). */
  replaces?: string;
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
  /** The player, read every animation frame to draw the lines while the video plays. */
  player: RefObject<PlayerHandle | null>;
  /** Draw the field lines where the mapping puts them, to check it against the painted lines. */
  showLines: boolean;
  /** Bumped when anchors change. */
  version: number;
  /** A proposed anchor to show the lines of, at its own frame (venue matching). */
  preview?: { id: string; t: number } | null;
  draft: AnchorDraft | null;
  landmarkLabels: Map<string, string>;
  onClick: (at: Vec2) => void;
  /** A placed mark dragged to a new spot. */
  onMove: (landmark: Landmark["id"], at: Vec2) => void;
}

/** Field lines over the video, and the marks being clicked while anchoring a frame (coach-only). */
export function FieldOverlay({
  filmId,
  run,
  nowSec,
  paused,
  player,
  showLines,
  version,
  preview,
  draft,
  landmarkLabels,
  onClick,
  onMove,
}: Props) {
  const [view, setView] = useState<{ key: string; view: View } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The mark being dragged, where it is now (saved to the draft when let go).
  const [dragging, setDragging] = useState<{ landmark: Landmark["id"]; at: Vec2 } | null>(null);
  const frameRef = useRef<HTMLDivElement>(null);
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

  if (!paused && showLines && !draft) return <LiveFieldLines filmId={filmId} run={run} nowSec={nowSec} player={player} version={version} />;
  if (!paused || (!showLines && !draft)) return null;
  const rect = contentRect(run.width, run.height);
  const shown = !draft && view?.key === key ? view.view : null;
  const markAt = (p: { landmark: Landmark["id"]; image: Vec2 }) => (dragging?.landmark === p.landmark ? dragging.at : p.image);
  // The hint takes the first corner with no mark in it, so it never covers a mark or its label.
  const hintCorner =
    HINT_CORNERS.find((c) => !draft?.points.some((p) => c.holds(markAt(p))))?.className ?? "left-2 top-2";
  // With every mark placed and none waiting for a click, the panel says what to do; the picture stays clear.
  const hintShown = !draft || draft.tracing !== null || draft.next !== null || draft.points.length === 0;

  const place = (e: React.MouseEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - box.left) / box.width;
    const y = (e.clientY - box.top) / box.height;
    if (x >= 0 && x <= 1 && y >= 0 && y <= 1) onClick([x, y]);
  };

  // Where a pointer is on the frame, kept inside it (the box is measured with the zoom applied).
  const onFrame = (e: React.PointerEvent): Vec2 | null => {
    const box = frameRef.current?.getBoundingClientRect();
    if (!box || box.width === 0 || box.height === 0) return null;
    const clamp = (v: number) => Math.min(1, Math.max(0, v));
    return [clamp((e.clientX - box.left) / box.width), clamp((e.clientY - box.top) / box.height)];
  };

  const grab = (landmark: Landmark["id"], at: Vec2) => (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return; // the right button pans the zoom
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging({ landmark, at });
  };
  const drag = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!dragging) return;
    const at = onFrame(e);
    if (at) setDragging({ ...dragging, at });
  };
  const drop = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!dragging) return;
    const at = onFrame(e) ?? dragging.at;
    onMove(dragging.landmark, at);
    setDragging(null);
  };
  // Arrow keys nudge a focused mark one pixel of the picture at a time (ten with Shift).
  const nudge = (landmark: Landmark["id"], at: Vec2) => (e: React.KeyboardEvent<HTMLButtonElement>) => {
    const step: Record<string, Vec2> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const d = step[e.key];
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    const k = e.shiftKey ? 10 : 1;
    const clamp = (v: number) => Math.min(1, Math.max(0, v));
    onMove(landmark, [clamp(at[0] + (d[0] * k) / run.width), clamp(at[1] + (d[1] * k) / run.height)]);
  };

  return (
    <div className={`absolute inset-0 ${draft ? "" : "pointer-events-none"}`} aria-label="Field">
      {(error || (shown && !shown.mapped) || draft) && hintShown && (
        <p className={`pointer-events-none absolute ${hintCorner} z-10 rounded bg-black/70 px-2 py-1 text-xs text-white`} role="status">
          {draft
            ? draft.tracing
              ? `Click along: ${landmarkLabels.get(draft.tracing) ?? draft.tracing} (any points on it)`
              : draft.next
                ? `Click: ${landmarkLabels.get(draft.next) ?? draft.next}${draft.points.length ? ", or drag a mark to move it" : ""}`
                : draft.points.length
                  ? "Drag a mark onto its spot, or pick a mark or a line in the panel"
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
        ref={frameRef}
        className={`absolute ${draft ? "cursor-crosshair" : ""}`}
        style={{ left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.w * 100}%`, height: `${rect.h * 100}%` }}
      >
        {/* The picture to click on, under the marks: a click or drag on a mark never reaches it. */}
        {draft && <div className="absolute inset-0" onClick={place} aria-hidden />}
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
              style={{ left: `${p[0] * 100}%`, top: `${p[1] * 100}%`, scale: "var(--ui-scale, 1)" }}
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
        {draft?.points.map((p) => {
          const at = markAt(p);
          const label = landmarkLabels.get(p.landmark) ?? p.landmark;
          return (
            <span
              key={p.landmark}
              className="absolute z-20 -translate-x-1/2 -translate-y-1/2"
              style={{ left: `${at[0] * 100}%`, top: `${at[1] * 100}%`, scale: "var(--ui-scale, 1)" }}
            >
              <button
                type="button"
                aria-label={`Move ${label}`}
                title="Drag to move this mark (arrow keys nudge it)"
                data-mark={p.landmark}
                className={`-m-2 block touch-none p-2 ${dragging?.landmark === p.landmark ? "cursor-grabbing" : "cursor-grab"}`}
                onPointerDown={grab(p.landmark, p.image)}
                onPointerMove={drag}
                onPointerUp={drop}
                onPointerCancel={() => setDragging(null)}
                onKeyDown={nudge(p.landmark, p.image)}
              >
                <span className="block size-3 rounded-full border-2 border-black bg-sky-400" />
              </button>
              {/* Near the top edge the label goes below the mark, so the frame does not cut it off. */}
              <span
                className={`pointer-events-none absolute left-3 whitespace-nowrap rounded bg-black/70 px-1 text-[11px] text-white ${at[1] < 0.04 ? "top-2" : "top-[-4px]"}`}
              >
                {p.landmark}
              </span>
            </span>
          );
        })}
      </div>
    </div>
  );
}

/** Mappings are fetched in windows of this many seconds; the next one is fetched ahead while playing. */
/** Where the anchoring hint may sit (bottom right holds the zoom buttons), and the part of the picture each covers. */
const HINT_CORNERS: { className: string; holds: (at: Vec2) => boolean }[] = [
  { className: "left-2 top-2", holds: ([x, y]) => x < 0.5 && y < 0.1 },
  { className: "right-2 top-2", holds: ([x, y]) => x >= 0.5 && y < 0.1 },
  { className: "bottom-2 left-2", holds: ([x, y]) => x < 0.5 && y > 0.9 },
];

const LIVE_WINDOW_SEC = 20;

/**
 * The field lines while the video plays, on a canvas over the picture: every animation frame it reads the
 * player through a `PlaybackClock` and projects the field through the nearest processed frame's mapping.
 */
function LiveFieldLines({
  filmId,
  run,
  nowSec,
  player,
  version,
}: {
  filmId: string;
  run: TrackingRunInfo;
  nowSec: number;
  player: RefObject<PlayerHandle | null>;
  version: number;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const windows = useRef(new Map<string, LiveMappings>());
  const loading = useRef(new Set<string>());
  const start = Math.floor(nowSec / LIVE_WINDOW_SEC) * LIVE_WINDOW_SEC;
  const maxGapSec = 0.75 / run.processFps + 0.05;

  useEffect(() => {
    for (const s of [start, start + LIVE_WINDOW_SEC]) {
      const key = `${version}:${s}`;
      if (windows.current.has(key) || loading.current.has(key)) continue;
      loading.current.add(key);
      api<LiveMappings>(`/api/films/${filmId}/tracking/field/mappings?from=${s}&to=${s + LIVE_WINDOW_SEC}`)
        .then((m) => {
          windows.current.set(key, m);
          // Keep a few windows: the ones around the playhead.
          for (const k of windows.current.keys()) {
            const [v, w] = k.split(":").map(Number);
            if (v !== version || Math.abs(w! - s) > 2 * LIVE_WINDOW_SEC) windows.current.delete(k);
          }
        })
        .catch(() => undefined)
        .finally(() => loading.current.delete(key));
    }
  }, [filmId, start, version]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const host = hostRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !host || !ctx) return;
    const clock = new PlaybackClock();
    const rect = contentRect(run.width, run.height);
    let size = { w: 0, h: 0, dpr: 1 };
    let raf = 0;
    // The lines of the frame last drawn, so a frame's projection is worked out once.
    let drawn: { m: LiveMappings; k: number; lines: [Vec2, Vec2][] | null } | null = null;
    const resize = () => {
      const r = host.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      size = { w: r.width, h: r.height, dpr };
      canvas.width = Math.round(r.width * dpr);
      canvas.height = Math.round(r.height * dpr);
      drawn = null;
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(host);

    const tick = (ms: number) => {
      raf = requestAnimationFrame(tick);
      const p = player.current;
      if (!p) return;
      clock.observe(p.getTime(), p.isPlaying(), p.getPlaybackRate(), ms);
      const t = clock.timeAt(ms);
      const m = windows.current.get(`${version}:${Math.floor(t / LIVE_WINDOW_SEC) * LIVE_WINDOW_SEC}`);
      const k = m ? frameIndexAt(m.t, t, maxGapSec) : -1;
      if (drawn && drawn.m === m && drawn.k === k) return;
      const lines = m && k >= 0 ? linesAt(m, m.t[k]!, 0) : null;
      drawn = m ? { m, k, lines } : null;
      ctx.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
      ctx.clearRect(0, 0, size.w, size.h);
      if (!lines) return;
      const W = size.w * rect.w;
      const H = size.h * rect.h;
      const X0 = size.w * rect.x;
      const Y0 = size.h * rect.y;
      ctx.save();
      ctx.beginPath();
      ctx.rect(X0, Y0, W, H);
      ctx.clip();
      ctx.strokeStyle = "rgba(56,189,248,0.9)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (const [a, b] of lines) {
        ctx.moveTo(X0 + a[0] * W, Y0 + a[1] * H);
        ctx.lineTo(X0 + b[0] * W, Y0 + b[1] * H);
      }
      ctx.stroke();
      ctx.restore();
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, [player, run.width, run.height, maxGapSec, version]);

  return (
    <div ref={hostRef} className="pointer-events-none absolute inset-0" aria-label="Field lines">
      <canvas ref={canvasRef} className="size-full" />
    </div>
  );
}
