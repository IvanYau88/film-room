"use client";

import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useAnimationFrameEffect } from "@/hooks/use-animation-frame";
import { useTimeout } from "@/hooks/use-timeout";
import { loadOverlayFrames } from "./overlay-frames";
import { PlaybackClock } from "@/lib/playback-clock";
import { boxesAt, contentRect, frameAt } from "@/tracking/overlay";
import { Loupe } from "./loupe";
import { overlayShapeSetting } from "./overlay-shape";
import { useStoredSetting } from "./stored-setting";
import { OutlineLayer } from "./outline-layer";
import { fillOutlines, outlineIn, traceOutline, type Point } from "@/tracking/outline";
import { discAt, type Throw } from "@/tracking/throws";
import type { Area } from "@/tracking/area-hide";
import type { OverlayBox, OverlayFrame, TrackingRunInfo } from "@/tracking/types";
import type { Player } from "@/lib/types";
import type { PlayerHandle } from "./youtube-player";

/** Frames are fetched in windows of this many seconds; while playing, the next one is fetched ahead. */
const WINDOW_SEC = 6;

interface Props {
  filmId: string;
  run: TrackingRunInfo;
  roster: Player[];
  nowSec: number;
  /** Paused: clickable boxes. Playing: boxes and names drawn on a canvas, read off `player` every frame. */
  paused: boolean;
  /** The player, read every animation frame while playing (its own time reports come four times a second). */
  player?: RefObject<PlayerHandle | null>;
  selectedTrack: number | null;
  /** A track "Find all" is asking about: picked out with the player's name as a question. */
  spotlight?: { trackId: number; name: string } | null;
  /** Bumped after a label changes, so cached frames are fetched again. */
  version: number;
  /** Disc flights, drawn as a dot with a short trail while the disc is in the air. */
  throws?: Throw[];
  tags?: Record<number,string>;
  /**
   * Paused, a click on a box asks who it is (naming players, an admin's work). Without it the boxes only
   * show the names, as a coach sees them: no guesses, nothing to click.
   */
  onSelect?: (box: OverlayBox, t: number) => void;
  /**
   * "Hide area": the unnamed people whose box centre is inside the area the coach dragged over (far background,
   * a crowd off the field), to mark them all "Not a player"; with the area (fractions of the picture) and the
   * YouTube time of the frame, so the server can follow that patch of ground through the rest of the shot.
   */
  onHideArea?: (boxes: OverlayBox[], area: Area, atSec: number) => void;
  /**
   * Names just given, shown at once (track id -> player, null for cleared) until the boxes of label
   * version `untilVersion` arrive from the server.
   */
  pending?: { untilVersion: number; names: ReadonlyMap<number, string | null> } | null;
  /** The boxes of the paused frame, whenever they change: the page loads their "Likely" lists ahead. */
  onPausedFrame?: (boxes: OverlayBox[]) => void;
  /** The film's YouTube video, for the magnifier over the hovered (or picked) person. */
  videoId?: string;
  /** A track to follow in its own colour, paused and playing ("Name players": the person in question). */
  focusTrack?: number | null;
  /** Draw people off the field (sideline, bench) too; off by default. */
  showOffField?: boolean;
  /** Changes when the field mapping changes, so who is in play is read again. */
  fieldVersion?: number;
}

/** Unnamed boxes whose centre is inside the area [x1, y1, x2, y2] (fractions of the picture). */
export function boxesInArea(boxes: OverlayBox[], area: [number, number, number, number]): OverlayBox[] {
  const [x1, y1, x2, y2] = area;
  return boxes.filter((b) => {
    const cx = b.box[0] + b.box[2] / 2;
    const cy = b.box[1] + b.box[3] / 2;
    return !b.playerId && cx >= Math.min(x1, x2) && cx <= Math.max(x1, x2) && cy >= Math.min(y1, y2) && cy <= Math.max(y1, y2);
  });
}

/**
 * Tracked boxes over the video (coach-only). Paused, for an admin naming players, each box is a button:
 * clicking one asks who it is. Playing, the boxes and names follow the players on a canvas.
 */
export function TrackingOverlay({
  filmId,
  run,
  roster,
  nowSec,
  paused,
  player,
  selectedTrack,
  spotlight = null,
  version,
  throws = [],
  tags,
  onSelect,
  onHideArea,
  pending = null,
  onPausedFrame,
  videoId,
  focusTrack = null,
  showOffField = false,
  fieldVersion = 0,
}: Props) {
  // "Hide area" mode: the next drag over the picture picks the people to hide.
  const [hiding, setHiding] = useState(false);
  const [drag, setDrag] = useState<{ from: [number, number]; to: [number, number] } | null>(null);
  // Hovering a box a moment magnifies that person (`Loupe`); the magnifier stays loaded while paused.
  const [hovered, setHovered] = useState<number | null>(null);
  const [loupeOn, setLoupeOn] = useState(false);
  const hoverDelay = useTimeout();
  const hoverOn = (trackId: number) =>
    hoverDelay.start(250, () => {
      setHovered(trackId);
      setLoupeOn(true);
    });
  const hoverOff = () => {
    hoverDelay.cancel();
    setHovered(null);
  };
  // Outlines (the coach's choice in the tracking panel) where the tracker made them, boxes otherwise.
  const [shape] = useStoredSetting(overlayShapeSetting, "outlines");
  const outlines = shape === "outlines";
  // Cached windows belong to one set of labels and one offset; a change starts a fresh cache.
  const cacheKey = `${run.id}:${run.youtubeOffsetSec}:${version}:${fieldVersion}:${showOffField ? 1 : 0}:${outlines ? 1 : 0}`;
  const [cache, setCache] = useState<{ key: string; windows: Map<number, OverlayFrame[]> }>({ key: "", windows: new Map() });
  const [error, setError] = useState<string | null>(null);
  const loading = useRef(new Set<string>());
  const names = useMemo(() => new Map(roster.map((p) => [p.id, p.name])), [roster]);
  const windows = cache.key === cacheKey ? cache.windows : null;
  // While a new set of names loads, the old boxes stay up (with the names just given) instead of vanishing.
  const shownWindows = windows ?? (cache.key.startsWith(`${run.id}:${run.youtubeOffsetSec}:`) ? cache.windows : null);
  const applyPending = pending !== null && (version < pending.untilVersion || windows === null);

  const windowStart = Math.floor(nowSec / WINDOW_SEC) * WINDOW_SEC;
  // Playing without a player to read cannot draw, so it loads nothing.
  const live = !paused && player !== undefined;
  useEffect(() => {
    if (!paused && !live) return;
    // Playing: this window and the next, so boxes are there when playback crosses into it.
    for (const start of live ? [windowStart, windowStart + WINDOW_SEC] : [windowStart]) {
      const id = `${cacheKey}@${start}`;
      if (windows?.has(start) || loading.current.has(id)) continue;
      loading.current.add(id);
      const shapes = outlines ? "&outlines=1" : "";
      loadOverlayFrames(`/api/films/${filmId}/tracking/frames?from=${start - 1}&to=${start + WINDOW_SEC + 1}${shapes}`)
        .then(({ frames: loaded }) => {
          const all = outlines ? fillOutlines(loaded) : loaded;
          // People off the field at that moment are left off the video unless the coach asks for them.
          const frames = showOffField ? all : all.map((f) => ({ ...f, boxes: f.boxes.filter((b) => !b.offField) }));
          setError(null);
          setCache((c) => ({
            key: cacheKey,
            windows: new Map(c.key === cacheKey ? c.windows : []).set(start, frames),
          }));
        })
        .catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not load tracking"))
        .finally(() => loading.current.delete(id));
    }
  }, [paused, live, windowStart, windows, filmId, cacheKey, showOffField, outlines]);

  // The paused frame's boxes, for loading their "Likely" lists ahead (fresh boxes only, once per frame).
  const pausedFrame = paused && windows ? frameAt(windows.get(windowStart) ?? [], nowSec, 0.75 / run.processFps + 0.05) : null;
  const reportedRef = useRef<string>("");
  useEffect(() => {
    if (!pausedFrame || !onPausedFrame) return;
    const k = `${cacheKey}@${pausedFrame.t}`;
    if (reportedRef.current === k) return;
    reportedRef.current = k;
    onPausedFrame(pausedFrame.boxes);
  }, [pausedFrame, onPausedFrame, cacheKey]);

  if (!paused) {
    return live && windows ? (
      <LiveBoxes
        player={player}
        windows={windows}
        names={names}
        rect={contentRect(run.width, run.height)}
        maxGapSec={0.75 / run.processFps + 0.05}
        throws={throws}
        tags={tags}
        focusTrack={focusTrack}
        outlines={outlines}
      />
    ) : null;
  }
  const raw = frameAt(shownWindows?.get(windowStart) ?? [], nowSec, 0.75 / run.processFps + 0.05);
  const frame =
    raw && applyPending
      ? {
          ...raw,
          boxes: raw.boxes.map((b) =>
            pending.names.has(b.trackId) ? { ...b, playerId: pending.names.get(b.trackId) ?? null, suggestion: null } : b,
          ),
        }
      : raw;
  const rect = contentRect(run.width, run.height);
  const disc = discAt(throws, nowSec);

  return (
    <div className="pointer-events-none absolute inset-0" aria-label="Tracked players">
      {videoId && loupeOn && frame && !hiding && (
        <Loupe videoId={videoId} atSec={nowSec} box={frame.boxes.find((b) => b.trackId === hovered)?.box ?? null} />
      )}
      {error ? (
        <p className="absolute left-2 top-2 z-10 rounded bg-black/70 px-2 py-1 text-xs text-white" role="status">
          {error}
        </p>
      ) : (
        onSelect &&
        frame &&
        frame.boxes.length > 0 &&
        selectedTrack === null && (
          <p className="absolute left-2 top-2 z-10 rounded bg-black/60 px-2 py-1 text-xs text-white">
            {hiding ? "Drag over the people to hide (Esc to cancel)" : "Click a player to name them"}
          </p>
        )
      )}
      {onHideArea && frame && frame.boxes.some((b) => !b.playerId) && (
        <button
          type="button"
          className={`pointer-events-auto absolute left-2 top-9 z-10 rounded px-2 py-1 text-xs font-medium ${
            hiding ? "bg-negative text-white" : "bg-black/60 text-white hover:bg-black/80"
          }`}
          title="Drag over far-off people (another field, the stands, a sideline crowd) to mark them Not a player for the whole shot, following the drone as it pans"
          onClick={() => {
            setHiding((h) => !h);
            setDrag(null);
          }}
        >
          {hiding ? "Cancel" : "Hide area"}
        </button>
      )}
      <div
        className="absolute"
        style={{ left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.w * 100}%`, height: `${rect.h * 100}%` }}
      >
        {disc && (
          <svg className="absolute inset-0 size-full overflow-visible" viewBox="0 0 1 1" preserveAspectRatio="none" aria-label="Disc">
            <polyline
              points={disc.trail.map(([x, y]) => `${x},${y}`).join(" ")}
              fill="none"
              stroke="rgb(255 214 10 / 0.8)"
              strokeWidth={2}
              vectorEffect="non-scaling-stroke"
              strokeLinecap="round"
            />
          </svg>
        )}
        {disc && (
          <span
            className="absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-black/60 bg-[#ffd60a]"
            style={{ left: `${disc.xy[0] * 100}%`, top: `${disc.xy[1] * 100}%` }}
            aria-hidden
          />
        )}
        {hiding && frame && (
          <div
            className="pointer-events-auto absolute inset-0 z-[5] cursor-crosshair"
            tabIndex={-1}
            ref={(el) => el?.focus()}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setHiding(false);
                setDrag(null);
              }
            }}
            onPointerDown={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              const p: [number, number] = [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
              e.currentTarget.setPointerCapture(e.pointerId);
              setDrag({ from: p, to: p });
            }}
            onPointerMove={(e) => {
              if (!drag) return;
              const r = e.currentTarget.getBoundingClientRect();
              setDrag({ ...drag, to: [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height] });
            }}
            onPointerUp={() => {
              if (!drag) return;
              const picked = boxesInArea(frame.boxes, [drag.from[0], drag.from[1], drag.to[0], drag.to[1]]);
              const area = {
                x1: Math.min(drag.from[0], drag.to[0]),
                y1: Math.min(drag.from[1], drag.to[1]),
                x2: Math.max(drag.from[0], drag.to[0]),
                y2: Math.max(drag.from[1], drag.to[1]),
              };
              setDrag(null);
              setHiding(false);
              // A click is not an area; a drag hides whoever stands there through the shot, even out of view now.
              if (area.x2 - area.x1 > 0.01 && area.y2 - area.y1 > 0.01) onHideArea?.(picked, area, frame.t);
            }}
          >
            {drag && (
              <div
                className="absolute border-2 border-negative bg-negative/15"
                style={{
                  left: `${Math.min(drag.from[0], drag.to[0]) * 100}%`,
                  top: `${Math.min(drag.from[1], drag.to[1]) * 100}%`,
                  width: `${Math.abs(drag.to[0] - drag.from[0]) * 100}%`,
                  height: `${Math.abs(drag.to[1] - drag.from[1]) * 100}%`,
                }}
              />
            )}
          </div>
        )}
        {outlines && frame && (
          <OutlineLayer
            boxes={frame.boxes}
            names={names}
            selectedTrack={selectedTrack}
            spotlightTrack={spotlight?.trackId ?? null}
            focusTrack={focusTrack}
          />
        )}
        {frame?.boxes.map((b, _i, all) => {
          const [x, y, w, h] = b.box;
          const name = b.playerId ? names.get(b.playerId) : undefined;
          // A player on two boxes in this frame: one of the names is wrong (Crossings, "Same name on two boxes").
          const twice = !!b.playerId && all.some((o) => o !== b && o.playerId === b.playerId);
          const asked = !name && spotlight?.trackId === b.trackId ? spotlight.name : undefined;
          // The tracker's guesses are for whoever names players; a coach sees only the names given.
          const guess = asked ?? (onSelect && !name && b.suggestion ? names.get(b.suggestion.playerId) : undefined);
          const other = !asked && guess && b.suggestion?.alternative ? names.get(b.suggestion.alternative.playerId) : undefined;
          const selected = b.trackId === selectedTrack || asked !== undefined;
          const focused = b.trackId === focusTrack;
          // With an outline drawn, the box is only the click target (and the name tag's anchor).
          const shaped = outlines && !!b.outline;
          const tone = shaped
            ? "border-transparent"
            : focused
            ? "border-[3px] border-fuchsia-400 bg-fuchsia-400/15"
            : twice
            ? "border-negative bg-negative/15"
            : name
            ? "border-primary bg-primary/10"
            : guess
              ? "border-dashed border-coaching"
              : b.opponent
                ? "border-white/35"
                : "border-white/80";
          const label = name ?? (guess ? (other ? `${guess} or ${other}?` : `${guess}?`) : tags?.[b.trackId]);
          // A box at the frame's edge (a player walking in or out) keeps its tag inside the picture.
          const tagAt = x + w / 2 > 0.9 ? "right-0" : x + w / 2 < 0.1 ? "left-0" : "left-1/2 -translate-x-1/2";
          const tag = label && (
            <span
              className={`absolute bottom-full ${tagAt} mb-0.5 whitespace-nowrap rounded px-1 text-[11px] font-semibold leading-4 ${
                focused ? "bg-fuchsia-400 text-black" : twice ? "bg-negative text-white" : name ? "bg-primary text-primary-foreground" : "bg-coaching text-black"
              }`}
              // Zoomed in, the tag stays readable: the same size on screen, grown from the box's top edge.
              style={{ scale: "var(--ui-scale, 1)", transformOrigin: tagAt === "right-0" ? "bottom right" : tagAt === "left-0" ? "bottom left" : "bottom center" }}
            >
              {label}
            </span>
          );
          const place = {
            left: `calc(${(x + w / 2) * 100}% - max(${(w / 2) * 100}%, 7px))`,
            top: `calc(${(y + h / 2) * 100}% - max(${(h / 2) * 100}%, 10px))`,
            width: `max(${w * 100}%, 14px)`,
            height: `max(${h * 100}%, 20px)`,
            zIndex: selected ? 3 : label ? 2 : 1,
            // Zoomed in (`VideoZoom`, `MainFollow`), the border stays 2 px on screen.
            borderWidth: "calc(2px * var(--ui-scale, 1))",
          };
          if (!onSelect) {
            return (
              <span key={b.trackId} className={`absolute rounded-[3px] border-2 ${tone} ${b.interp ? "opacity-60" : ""}`} style={place}>
                {tag}
              </span>
            );
          }
          return (
            <button
              key={b.trackId}
              type="button"
              onClick={() => onSelect(b, frame.t)}
              onPointerEnter={(e) => e.pointerType === "mouse" && hoverOn(b.trackId)}
              onPointerLeave={hoverOff}
              title={
                twice
                  ? `${name} is on two boxes here. Name the right box ${name} again to take it off the other.`
                  : name
                  ? `${name} (track ${b.trackId})`
                  : b.opponent ? `Opponent (track ${b.trackId})` : `Who is this? (track ${b.trackId})`}
              aria-label={name ? `${name}, track ${b.trackId}` : b.opponent ? `Opponent, track ${b.trackId}` : `Unnamed player, track ${b.trackId}`}
              aria-pressed={selected}
              className={`pointer-events-auto absolute rounded-[3px] border-2 ${tone} ${
                selected && !shaped ? (asked ? "outline-2 outline-offset-2 outline-coaching" : "outline-2 outline-offset-2 outline-white") : ""
              } ${b.interp ? "opacity-60" : ""} cursor-pointer transition-[outline] ${
                shaped ? "" : "hover:outline-2 hover:outline-offset-1 hover:outline-white/70"
              }`}
              // A minimum hit size, centred on the box, so far players stay clickable. Named and selected
              // boxes sit on top so their name tags are not hidden under a neighbour.
              style={place}
            >
              {tag}
            </button>
          );
        })}
      </div>
    </div>
  );
}

const NAMED = "#7c9cff";
const GUESS = "#ffb547";
/** A name on two boxes in one frame: one of them is wrong. */
const TWICE = "#f87171";
/** The person in question ("Name players"): a colour no other box uses. */
const FOCUS = "#e879f9";

/**
 * Boxes and names while the video plays, on a canvas over the picture. Every animation frame it reads the
 * player through a `PlaybackClock` and slides each box between the tracker's frames (`boxesAt`). Not clickable:
 * pause to name someone.
 */
function LiveBoxes({
  player,
  windows,
  names,
  rect,
  maxGapSec,
  throws,
  tags,
  focusTrack = null,
  outlines = false,
}: {
  player: RefObject<PlayerHandle | null>;
  windows: Map<number, OverlayFrame[]>;
  names: Map<string, string>;
  rect: { x: number; y: number; w: number; h: number };
  maxGapSec: number;
  throws: Throw[];
  tags?: Record<number,string>;
  focusTrack?: number | null;
  /** Draw each person's outline where it has one, instead of the box. */
  outlines?: boolean;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const latest = useRef({ windows, names, throws, focusTrack, outlines, tags });
  useEffect(() => {
    latest.current = { windows, names, throws, focusTrack, outlines, tags };
  }, [windows, names, throws, focusTrack, outlines, tags]);

  useAnimationFrameEffect(() => {
    const canvas = canvasRef.current;
    const host = hostRef.current;
    if (!canvas || !host) return null;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    const clock = new PlaybackClock();
    let size = { w: 0, h: 0, dpr: 1 };
    const resize = () => {
      const r = host.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      size = { w: r.width, h: r.height, dpr };
      canvas.width = Math.round(r.width * dpr);
      canvas.height = Math.round(r.height * dpr);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(host);

    const tick = (ms: number) => {
      const p = player.current;
      if (!p) return;
      clock.observe(p.getTime(), p.isPlaying(), p.getPlaybackRate(), ms);
      const t = clock.timeAt(ms);
      const { windows: all, names: who, throws: flights } = latest.current;
      const frames = all.get(Math.floor(t / WINDOW_SEC) * WINDOW_SEC) ?? [];
      const frame = boxesAt(frames, t, maxGapSec);
      ctx.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
      ctx.clearRect(0, 0, size.w, size.h);
      const W = size.w * rect.w;
      const H = size.h * rect.h;
      const X0 = size.w * rect.x;
      const Y0 = size.h * rect.y;
      ctx.font = "600 11px ui-sans-serif, system-ui, sans-serif";
      ctx.textBaseline = "bottom";
      const boxes = frame?.boxes ?? [];
      for (const b of boxes) {
        const [x, y, w, h] = b.box;
        const name = b.playerId ? who.get(b.playerId) : undefined;
        const twice = !!b.playerId && boxes.some((o) => o !== b && o.playerId === b.playerId);
        const guess = !name && b.suggestion ? who.get(b.suggestion.playerId) : undefined;
        const px = X0 + x * W;
        const py = Y0 + y * H;
        ctx.globalAlpha = b.interp ? 0.6 : 1;
        ctx.lineWidth = 2;
        ctx.setLineDash(name || !guess ? [] : [4, 3]);
        const focused = b.trackId === latest.current.focusTrack;
        ctx.strokeStyle = focused ? FOCUS : twice ? TWICE : name ? NAMED : guess ? GUESS : b.opponent ? "rgba(255,255,255,0.35)" : "rgba(255,255,255,0.8)";
        ctx.lineWidth = focused ? 3 : 2;
        if (focused) ctx.setLineDash([]);
        // The tag sits above the head of an outline, or above the box.
        let top = py;
        let mid = px + (w * W) / 2;
        const shape: Point[] | null =
          latest.current.outlines && b.outline ? outlineIn(b.box, b.outline, b.outlineTo, b.outlineK) : null;
        ctx.beginPath();
        if (shape && traceOutline(ctx, shape, ([ox, oy]) => [X0 + ox * W, Y0 + oy * H])) {
          ctx.lineJoin = "round";
          const stroke = ctx.strokeStyle;
          ctx.fillStyle = typeof stroke === "string" ? stroke : "#ffffff";
          ctx.globalAlpha = (b.interp ? 0.6 : 1) * 0.15;
          ctx.fill();
          ctx.globalAlpha = b.interp ? 0.6 : 1;
          ctx.stroke();
          const head = shape[0]!;
          top = Y0 + Math.min(...shape.map((p) => p[1])) * H;
          mid = X0 + head[0] * W;
        } else {
          ctx.strokeRect(px, py, w * W, h * H);
        }
        const label = name ?? (guess ? `${guess}?` : latest.current.tags?.[b.trackId]);
        if (label) {
          const tw = ctx.measureText(label).width + 6;
          const lx = Math.min(Math.max(mid - tw / 2, 0), size.w - tw);
          ctx.setLineDash([]);
          ctx.fillStyle = focused ? FOCUS : twice ? TWICE : name ? NAMED : GUESS;
          ctx.fillRect(lx, top - 16, tw, 15);
          ctx.fillStyle = "#0b1020";
          ctx.fillText(label, lx + 3, top - 2);
        }
      }
      ctx.globalAlpha = 1;
      const disc = discAt(flights, t);
      if (disc) {
        ctx.setLineDash([]);
        ctx.strokeStyle = "rgba(255,214,10,0.8)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        disc.trail.forEach(([dx, dy], k) => (k ? ctx.lineTo(X0 + dx * W, Y0 + dy * H) : ctx.moveTo(X0 + dx * W, Y0 + dy * H)));
        ctx.stroke();
        ctx.fillStyle = "#ffd60a";
        ctx.beginPath();
        ctx.arc(X0 + disc.xy[0] * W, Y0 + disc.xy[1] * H, 4, 0, Math.PI * 2);
        ctx.fill();
      }
    };
    return { frame: tick, stop: () => observer.disconnect() };
  }, [player, rect.x, rect.y, rect.w, rect.h, maxGapSec]);

  return (
    <div ref={hostRef} className="pointer-events-none absolute inset-0" aria-hidden>
      <canvas ref={canvasRef} className="size-full" />
    </div>
  );
}
