"use client";

import { useEffect, useImperativeHandle, useRef, type ReactNode, type Ref } from "react";

export interface PlayerHandle {
  getTime(): number;
  getDuration(): number;
  isPlaying(): boolean;
  seekTo(seconds: number): void;
  toggle(): void;
  /** Seek to `start`, play, and pause when `end` is reached. */
  playClip(range: { start: number; end: number }): void;
  /** Switch to another video, optionally playing a clip from it. */
  load(videoId: string, range?: { start: number; end: number }): void;
}

interface Props {
  videoId: string;
  ref?: Ref<PlayerHandle>;
  onReady?: (durationSec: number) => void;
  onTick?: (timeSec: number, playing: boolean) => void;
  /** Drawn over the video (the tracking overlay); it must pass clicks through where it draws nothing. */
  children?: ReactNode;
}

let apiPromise: Promise<void> | undefined;

function loadYouTubeApi(): Promise<void> {
  if (typeof window === "undefined") return new Promise(() => {});
  if (window.YT?.Player) return Promise.resolve();
  apiPromise ??= new Promise<void>((resolve) => {
    const previous = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      previous?.();
      resolve();
    };
    const script = document.createElement("script");
    script.src = "https://www.youtube.com/iframe_api";
    document.head.appendChild(script);
  });
  return apiPromise;
}

/** Beyond this many seconds past a clip's end the viewer has seeked on purpose; stop enforcing the stop. */
const SEEK_AWAY_SECONDS = 1.5;

export function YouTubePlayer({ videoId, ref, onReady, onTick, children }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<YT.Player | null>(null);
  const readyRef = useRef(false);
  const pendingRef = useRef<{ videoId: string; range?: { start: number; end: number } } | null>(null);
  const clipRef = useRef<{ start: number; end: number } | null>(null);
  const currentIdRef = useRef(videoId);
  const callbacks = useRef({ onReady, onTick });
  useEffect(() => {
    callbacks.current = { onReady, onTick };
  });

  const apply = (id: string, range?: { start: number; end: number }) => {
    const player = playerRef.current;
    if (!player || !readyRef.current) {
      pendingRef.current = { videoId: id, range };
      return;
    }
    clipRef.current = range ?? null;
    if (id !== currentIdRef.current) {
      currentIdRef.current = id;
      if (range) player.loadVideoById({ videoId: id, startSeconds: range.start });
      else player.cueVideoById({ videoId: id });
    } else if (range) {
      player.seekTo(range.start, true);
      player.playVideo();
    }
  };

  useImperativeHandle(ref, () => ({
    getTime: () => playerRef.current?.getCurrentTime?.() ?? 0,
    getDuration: () => playerRef.current?.getDuration?.() ?? 0,
    isPlaying: () => playerRef.current?.getPlayerState?.() === 1,
    seekTo: (s) => {
      clipRef.current = null;
      playerRef.current?.seekTo(s, true);
    },
    toggle: () => {
      const player = playerRef.current;
      if (!player) return;
      if (player.getPlayerState() === 1) player.pauseVideo();
      else player.playVideo();
    },
    playClip: (range) => apply(currentIdRef.current, range),
    load: (id, range) => apply(id, range),
  }));

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    const host = hostRef.current;

    loadYouTubeApi().then(() => {
      if (cancelled || !host) return;
      const mount = document.createElement("div");
      host.appendChild(mount);
      playerRef.current = new YT.Player(mount, {
        videoId: currentIdRef.current,
        width: "100%",
        height: "100%",
        playerVars: { playsinline: 1, rel: 0, modestbranding: 1, origin: window.location.origin },
        events: {
          onReady: () => {
            readyRef.current = true;
            callbacks.current.onReady?.(playerRef.current?.getDuration() ?? 0);
            const pending = pendingRef.current;
            pendingRef.current = null;
            if (pending) apply(pending.videoId, pending.range);
          },
          onStateChange: (e) => {
            if (e.data === YT.PlayerState.CUED || e.data === YT.PlayerState.PLAYING) {
              const duration = playerRef.current?.getDuration() ?? 0;
              if (duration > 0) callbacks.current.onReady?.(duration);
            }
            if (e.data === YT.PlayerState.PAUSED) clipRef.current = null;
          },
        },
      });

      timer = setInterval(() => {
        const player = playerRef.current;
        if (!player || !readyRef.current) return;
        const t = player.getCurrentTime();
        const playing = player.getPlayerState() === 1;
        const clip = clipRef.current;
        if (clip && playing) {
          if (t >= clip.end) {
            player.pauseVideo();
            player.seekTo(clip.end, true);
            clipRef.current = null;
          } else if (t > clip.end + SEEK_AWAY_SECONDS || t < clip.start - SEEK_AWAY_SECONDS) {
            clipRef.current = null;
          }
        }
        callbacks.current.onTick?.(t, playing);
      }, 250);
    });

    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
      playerRef.current?.destroy?.();
      playerRef.current = null;
      readyRef.current = false;
      if (host) host.innerHTML = "";
    };
    // The player is created once; later video changes go through the handle.
  }, []);

  return (
    <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-black">
      <div ref={hostRef} className="absolute inset-0 [&_iframe]:size-full" />
      {children}
    </div>
  );
}
