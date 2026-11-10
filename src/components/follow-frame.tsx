"use client";

import { useEffect, useRef, useState } from "react";
import { PlaybackClock } from "@/lib/playback-clock";
import type { PenView } from "@/pen/render";
import type { Stroke } from "@/pen/strokes";
import { boxOnPath, cropTransform, EMBED_SCALE, FollowCamera, FULL_FRAME, type PathPoint } from "@/tracking/follow";
import { StrokeLayer } from "./stroke-layer";
import { btn, btnPrimary } from "./ui";
import { YouTubePlayer, type PlayerHandle } from "./youtube-player";

interface Props {
  videoId: string;
  range: { start: number; end: number };
  /** The followed player's boxes over the clip, on the YouTube clock and in the 16:9 player box. */
  path: PathPoint[];
  strokes?: Stroke[];
  /** Changes each time the clip is played again (see `StrokeLayer`). */
  pass?: number | string;
}

/**
 * The YouTube embed zoomed in on one player. The embed cannot give us frames to crop, so it is laid out
 * `EMBED_SCALE` times larger than the frame (YouTube then serves a sharp stream) and scaled down and
 * moved with a CSS transform, inside a clipped 16:9 frame, to keep the player centred. The camera is the
 * same smoothed one the coach's file view uses; it eases back out when the player is lost for over a
 * second. YouTube's own controls are off (they would be zoomed too), so Play and Restart are ours, and
 * the clip stops at its end.
 */
export function FollowFrame({ videoId, range, path, strokes = [], pass = 0 }: Props) {
  const player = useRef<PlayerHandle>(null);
  const stage = useRef<HTMLDivElement>(null);
  const view = useRef<PenView>(FULL_FRAME);
  const [playing, setPlaying] = useState(false);
  const [run, setRun] = useState(0);
  const latest = useRef({ path, range });
  useEffect(() => {
    latest.current = { path, range };
  });

  useEffect(() => {
    // Not ready yet on the first pass: the player holds this until it is.
    player.current?.load(videoId, latest.current.range);
  }, [videoId, run]);

  useEffect(() => {
    const clock = new PlaybackClock();
    const camera = new FollowCamera();
    let last = performance.now();
    let lastT = -Infinity;
    let frame = 0;
    const tick = (ms: number) => {
      frame = requestAnimationFrame(tick);
      const p = player.current;
      const isPlaying = p?.isPlaying() ?? false;
      if (p) clock.observe(p.getTime(), isPlaying, p.getPlaybackRate(), ms);
      const t = clock.timeAt(ms);
      const box = boxOnPath(latest.current.path, t);
      // A seek or a restart: go straight to the player instead of sweeping there.
      if (Math.abs(t - lastT) > 1) camera.reset(box);
      lastT = t;
      // Paused, the camera holds where it is.
      const crop = camera.update(box, isPlaying ? (ms - last) / 1000 : 0);
      last = ms;
      view.current = crop;
      if (stage.current) stage.current.style.transform = cropTransform(crop, 1 / EMBED_SCALE);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);

  const restart = () => setRun((n) => n + 1);
  const toggle = () => {
    const p = player.current;
    if (!p) return;
    if (p.isPlaying()) p.toggle();
    else if (p.getTime() >= range.end - 0.1) restart();
    else p.playClip({ start: Math.max(range.start, p.getTime()), end: range.end });
  };

  return (
    <div>
      <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-black">
        <div
          ref={stage}
          className="pointer-events-none absolute left-0 top-0 origin-top-left will-change-transform"
          style={{ width: `${EMBED_SCALE * 100}%`, height: `${EMBED_SCALE * 100}%` }}
        >
          <YouTubePlayer ref={player} videoId={videoId} controls={false} onTick={(_t, p) => setPlaying(p)} />
        </div>
        <StrokeLayer player={player} strokes={strokes} pass={pass} view={view} />
      </div>
      <div className="mt-2 flex gap-2">
        <button type="button" className={btnPrimary} onClick={toggle}>
          {playing ? "Pause" : "Play"}
        </button>
        <button type="button" className={btn} onClick={restart}>
          Restart
        </button>
      </div>
    </div>
  );
}
