"use client";

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { useAnimationFrameEffect } from "@/hooks/use-animation-frame";
import { PlaybackClock } from "@/lib/playback-clock";
import { drawScene, WHOLE_PICTURE, type PenView } from "@/pen/render";
import {
  dueFreeze,
  farEnough,
  freezesOf,
  isDrawing,
  makePoint,
  MAX_STROKE_POINTS,
  newStrokeId,
  rearm,
  type PenColor,
  type PenTool,
  type Stroke,
} from "@/pen/strokes";
import type { PlayerHandle } from "./youtube-player";

export interface Pen {
  tool: PenTool;
  color: PenColor;
  onStroke: (stroke: Stroke) => void;
}

interface Props {
  player: RefObject<PlayerHandle | null>;
  /** The clip's strokes, replayed on the video clock. */
  strokes: Stroke[];
  /** The coach drawing: new strokes go to `onStroke`. Without it the layer only replays, and clicks pass through. */
  pen?: Pen | null;
  /** Changes each time the clip is played again, so its paused-frame drawings pause playback again. */
  pass?: number | string;
  /** The part of the picture on screen, read every frame (a follow view zooms in); the whole picture without it. */
  view?: RefObject<PenView>;
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * The pen layer over the YouTube embed (a cross-origin iframe, so drawing happens on a canvas above
 * it). It reads the player every animation frame through a `PlaybackClock`, so strokes drawn while
 * playing replay smoothly even though the embed reports its time only about four times a second.
 */
export function StrokeLayer({ player, strokes, pen = null, pass, view }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const clock = useRef(new PlaybackClock());
  // A stroke goes to the clip it was started on, whatever is being shown when the pen lifts.
  const live = useRef<{ stroke: Stroke; pointerId: number; onStroke: Pen["onStroke"] } | null>(null);
  const shown = useRef(new Set<number>());
  const latest = useRef({ strokes, freezes: freezesOf(strokes) });
  const [holding, setHolding] = useState(false);

  useEffect(() => {
    latest.current = { strokes, freezes: freezesOf(strokes) };
  }, [strokes]);

  const finish = useCallback(() => {
    const current = live.current;
    live.current = null;
    if (current && isDrawing(current.stroke)) current.onStroke(current.stroke);
  }, []);

  // The pen going away (Done, or its clip no longer playing) ends the stroke in progress on its clip.
  const penOn = pen !== null;
  useEffect(() => {
    if (!penOn) finish();
  }, [penOn, finish]);

  // A new pass over the clip: its paused-frame drawings pause playback again.
  useEffect(() => {
    shown.current.clear();
  }, [pass]);

  useAnimationFrameEffect(() => {
    const canvas = canvasRef.current;
    const host = hostRef.current;
    if (!canvas || !host) return null;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    let size = { w: 0, h: 0, dpr: 1 };
    let drawn = "";

    const resize = () => {
      const rect = host.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      size = { w: rect.width, h: rect.height, dpr };
      canvas.width = Math.round(rect.width * dpr);
      canvas.height = Math.round(rect.height * dpr);
      drawn = "";
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(host);

    // When the current hold started; the player takes a moment to pause, so playing right after is not an early end.
    let hold: { since: number; until: number } | null = null;

    const tick = (ms: number) => {
      const p = player.current;
      const playing = p?.isPlaying() ?? false;
      if (p) clock.current.observe(p.getTime(), playing, p.getPlaybackRate(), ms);
      const now = clock.current.timeAt(ms);
      const { strokes: all, freezes } = latest.current;

      rearm(shown.current, now);
      if (hold && ((playing && ms - hold.since > 750) || ms > hold.until + 750)) {
        hold = null;
        setHolding(false);
      }
      // Replay pauses on a paused-frame drawing, but never under the coach's pen.
      if (p && playing && !hold && !live.current) {
        const due = dueFreeze(freezes, now, shown.current);
        if (due) {
          shown.current.add(due.atSec);
          p.hold(due.atSec, due.seconds);
          hold = { since: ms, until: ms + due.seconds * 1000 };
          setHolding(true);
        }
      }

      const current = live.current?.stroke ?? null;
      const zoom = view?.current ?? WHOLE_PICTURE;
      const key = `${zoom.x}|${zoom.y}|${zoom.size}|${now}|${all.length}|${all[all.length - 1]?.id}|${current?.points.length ?? -1}|${current?.points.at(-1)}|${current?.id}`;
      if (key === drawn) return;
      drawn = key;
      ctx.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
      drawScene(ctx, all, now, current, size.w, size.h, zoom);
    };
    return { frame: tick, stop: () => observer.disconnect() };
  }, [player, view]);

  const position = (e: { clientX: number; clientY: number }) => {
    const rect = hostRef.current!.getBoundingClientRect();
    return { x: (e.clientX - rect.left) / rect.width, y: (e.clientY - rect.top) / rect.height };
  };

  const videoNow = () => clock.current.timeAt(performance.now());

  const start = (e: ReactPointerEvent<HTMLDivElement>) => {
    const p = player.current;
    if (!pen || !p || live.current || (e.pointerType === "mouse" && e.button !== 0)) return;
    e.preventDefault();
    // Keeps the line going when the pen leaves the video; not every pointer can be captured.
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    const { x, y } = position(e);
    const frozen = !p.isPlaying();
    const atSec = round3(frozen ? p.getTime() : videoNow());
    // Drawing on the frame the coach is looking at counts as having shown it.
    if (frozen) shown.current.add(atSec);
    live.current = {
      pointerId: e.pointerId,
      onStroke: pen.onStroke,
      stroke: { id: newStrokeId(), tool: pen.tool, color: pen.color, atSec, frozen, points: [makePoint(x, y, 0)] },
    };
  };

  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    const current = live.current;
    if (!current || e.pointerId !== current.pointerId) return;
    const events = e.nativeEvent.getCoalescedEvents?.() ?? [];
    for (const ev of events.length ? events : [e.nativeEvent]) {
      const { stroke } = live.current!;
      const { x, y } = position(ev);
      if (!farEnough(stroke.points[stroke.points.length - 1], x, y)) continue;
      const dt = stroke.frozen ? 0 : videoNow() - stroke.atSec;
      if (stroke.tool === "ring") {
        stroke.points[1] = makePoint(x, y, dt);
        continue;
      }
      const full = () => stroke.points.length >= MAX_STROKE_POINTS;
      // Carried on as a second stroke, an arrow would get two heads and an area two halves.
      const oneShape = stroke.tool === "arrow" || stroke.tool === "area";
      if (oneShape && full()) continue;
      stroke.points.push(makePoint(x, y, dt));
      if (!oneShape && full()) {
        // A very long line carries on as a new stroke from where this one ends.
        const last = stroke.points[stroke.points.length - 1]!;
        finish();
        const atSec = round3(stroke.atSec + last[2]);
        live.current = {
          pointerId: current.pointerId,
          onStroke: current.onStroke,
          stroke: { ...stroke, id: newStrokeId(), atSec, points: [[last[0], last[1], 0]] },
        };
      }
    }
  };

  const end = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (live.current?.pointerId === e.pointerId) finish();
  };

  return (
    <div
      ref={hostRef}
      className={`absolute inset-0 ${pen ? "pointer-events-auto cursor-crosshair touch-none select-none" : "pointer-events-none"}`}
      aria-label={pen ? "Drawing area: draw over the video" : undefined}
      role={pen ? "application" : undefined}
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
    >
      <canvas ref={canvasRef} className="absolute inset-0 size-full" aria-hidden />
      {holding && (
        <p className="absolute left-2 top-2 rounded bg-black/70 px-2 py-1 text-xs font-medium text-white" role="status">
          Paused on a drawing
        </p>
      )}
    </div>
  );
}
