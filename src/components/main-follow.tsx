"use client";

import { useState, type RefObject } from "react";
import { useAnimationFrameEffect } from "@/hooks/use-animation-frame";
import { PlaybackClock } from "@/lib/playback-clock";
import { dropFarWindows, onEnterWindow } from "@/lib/playback-windows";
import { boxOnPath, cropTransform, EMBED_SCALE, FollowCamera, followPath, followStatus, stageUiScale, type FollowStatus } from "@/tracking/follow";
import { contentRect } from "@/tracking/overlay";
import type { OverlayFrame, TrackingRunInfo } from "@/tracking/types";
import { loadOverlayFrames } from "./overlay-frames";
import type { PlayerHandle } from "./youtube-player";

/** Seconds of tracking loaded per request, as the overlay does (a request may cover at most 30 s). */
const WINDOW_SEC = 20;
/** Windows kept: the one playing, the next, and a couple behind for seeking back. */
const KEEP_WINDOWS = 4;

interface Props {
  filmId: string;
  run: TrackingRunInfo;
  playerId: string;
  name: string;
  player: RefObject<PlayerHandle | null>;
  /** The layer holding the embed and everything drawn on it (`YouTubePlayer`'s stage): zoomed as one. */
  getStage: () => HTMLDivElement | null;
  /** Changes when names change, so the player's boxes are read again. */
  version: number;
}

/**
 * Follow one player on the main video: the embed and its overlays are zoomed onto them with the same smoothed
 * camera as a clip's follow view (`FollowCamera`). The embed is laid out `EMBED_SCALE` times larger while
 * following, so YouTube serves a stream sharp enough to zoom into. When the player is off the field
 * (`in-play.ts`) or not tracked in this shot, the camera eases back out to the whole picture and zooms in
 * again when they are back. Renders the label over the video.
 */
export function MainFollow({ filmId, run, playerId, name, player, getStage, version }: Props) {
  const [status, setStatus] = useState<FollowStatus | "loading" | "error">("loading");
  // Counts the coach's "Try again": a window that failed is otherwise asked for only on entering it, never while paused on it.
  const [attempt, setAttempt] = useState(0);
  const key = `${filmId}:${run.id}:${run.youtubeOffsetSec}:${playerId}:${version}:${attempt}`;

  useAnimationFrameEffect(() => {
    const windows = new Map<number, OverlayFrame[]>();
    const loading = new Set<number>();
    const rect = contentRect(run.width, run.height);
    const clock = new PlaybackClock();
    const camera = new FollowCamera();
    let frames: OverlayFrame[] = [];
    let path = followPath(frames, playerId, rect);
    let last = performance.now();
    let lastT = -Infinity;
    let lastStatusAt = 0;
    let stopped = false;

    const rebuild = () => {
      frames = [...windows.entries()].sort((a, b) => a[0] - b[0]).flatMap(([, f]) => f);
      path = followPath(frames, playerId, rect);
    };
    const want = (start: number) => {
      if (start < 0 || windows.has(start) || loading.has(start)) return;
      loading.add(start);
      loadOverlayFrames(`/api/films/${filmId}/tracking/frames?from=${start - 1}&to=${start + WINDOW_SEC + 1}`)
        .then(({ frames: got }) => {
          if (stopped) return;
          windows.set(start, got);
          dropFarWindows(windows, playing, KEEP_WINDOWS);
          rebuild();
        })
        .catch(() => !stopped && setStatus("error"))
        .finally(() => loading.delete(start));
    };
    const enter = onEnterWindow(WINDOW_SEC, want);
    let playing = 0;

    const el = getStage();
    if (el) {
      el.style.width = `${EMBED_SCALE * 100}%`;
      el.style.height = `${EMBED_SCALE * 100}%`;
    }

    const tick = (ms: number) => {
      const p = player.current;
      if (!p) return;
      const isPlaying = p.isPlaying();
      clock.observe(p.getTime(), isPlaying, p.getPlaybackRate(), ms);
      const t = clock.timeAt(ms);
      playing = enter(t);
      const box = followStatus(frames, playerId, t) === "following" ? boxOnPath(path, t) : null;
      // A seek: go straight to the player instead of sweeping across the field.
      if (Math.abs(t - lastT) > 1.5) camera.reset(box);
      lastT = t;
      // Paused, the camera still settles, so stepping frame by frame keeps the player in view.
      const crop = camera.update(box, Math.min((ms - last) / 1000, 0.1));
      last = ms;
      if (el) {
        el.style.transform = cropTransform(crop, 1 / EMBED_SCALE);
        el.style.setProperty("--ui-scale", String(stageUiScale(crop, 1 / EMBED_SCALE)));
      }
      if (ms - lastStatusAt > 250) {
        lastStatusAt = ms;
        const loaded = windows.has(playing);
        setStatus((s) => (loaded ? followStatus(frames, playerId, t) : s === "error" ? s : "loading"));
      }
    };
    return {
      frame: tick,
      stop: () => {
        stopped = true;
        if (!el) return;
        el.style.transform = "";
        el.style.width = "";
        el.style.height = "";
        el.style.removeProperty("--ui-scale");
      },
    };
  }, [key, filmId, playerId, player, getStage, run.width, run.height]);

  const text =
    status === "following"
      ? `Following ${name}`
      : status === "off-field"
        ? `${name} is off the field`
        : status === "not-in-shot"
          ? `${name} is not in this shot`
          : status === "error"
            ? `Could not load where ${name} is`
            : `Following ${name}…`;

  return (
    <p
      role="status"
      aria-live="polite"
      className={`pointer-events-none absolute left-3 top-3 z-20 rounded-lg border-l-4 bg-black/70 px-3 py-1.5 text-sm font-medium text-white ${
        status === "following" ? "border-positive" : "border-coaching"
      }`}
    >
      {text}
      {status === "error" && (
        <button
          type="button"
          className="pointer-events-auto ml-2 underline underline-offset-2"
          onClick={() => {
            setStatus("loading");
            setAttempt(attempt + 1);
          }}
        >
          Try again
        </button>
      )}
    </p>
  );
}

