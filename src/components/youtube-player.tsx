"use client";

import { useEffect, useEffectEvent, useImperativeHandle, useRef, type ReactNode, type Ref } from "react";

export interface PlayerHandle {
  getTime(): number;
  getDuration(): number;
  isPlaying(): boolean;
  getPlaybackRate(): number;
  seekTo(seconds: number): void;
  /** Show the frame at `seconds`, paused, even if the video has not been started yet. */
  pauseAt(seconds: number): void;
  toggle(): void;
  /** Seek to `start`, play, and pause when `end` is reached. */
  playClip(range: { start: number; end: number }): void;
  /** Switch to another video, optionally playing a clip from it. */
  load(videoId: string, range?: { start: number; end: number }): void;
  /**
   * Pause on the frame at `atSec` for `seconds`, then play on (a drawing on a paused frame). A clip being
   * played still stops at its end. Pressing play, or seeking away, ends the hold early.
   */
  hold(atSec: number, seconds: number): void;
}

interface Props {
  videoId: string;
  ref?: Ref<PlayerHandle>;
  onReady?: (durationSec: number) => void;
  /**
   * About 4 times a second. `started` is false until the video has shown a frame of its own (played, or paused
   * on a frame by `pauseAt`): before that the embed shows YouTube's poster image, which nothing should be drawn on.
   */
  onTick?: (timeSec: number, playing: boolean, started: boolean) => void;
  /** A clip started by `playClip` or `load` played to its end (not when the viewer seeked away from it). */
  onClipEnd?: () => void;
  /** YouTube's own controls and keyboard shortcuts. Off in a follow view, which has its own play and pause. */
  controls?: boolean;
  /** No sound ever (a second embed showing a paused frame, like the magnifier). */
  muted?: boolean;
  /** Drawn over the video (tracking boxes, drawings); it must pass clicks through where it draws nothing. */
  children?: ReactNode;
  /**
   * The layer holding the embed and `children` (overlays, drawings), so a follow view can zoom them as one
   * (`MainFollow`). Fills the player box unless something sizes and transforms it.
   */
  stageRef?: Ref<HTMLDivElement>;
  /** Drawn over the video but outside the stage, so a zoom does not scale it (the follow label). */
  front?: ReactNode;
  /** Playback speed (slow motion), applied whenever the video starts playing. */
  rate?: number;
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

type Hold = { atSec: number; timer: ReturnType<typeof setTimeout> };

function endHold(hold: { current: Hold | null }) {
  if (hold.current) clearTimeout(hold.current.timer);
  hold.current = null;
}

/** Beyond this many seconds past a clip's end the viewer has seeked on purpose; stop enforcing the stop. */
const SEEK_AWAY_SECONDS = 1.5;

export function YouTubePlayer({ videoId, ref, onReady, onTick, onClipEnd, controls = true, muted = false, children, stageRef, front, rate = 1 }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<YT.Player | null>(null);
  const readyRef = useRef(false);
  const pendingRef = useRef<{ videoId: string; range?: { start: number; end: number } } | null>(null);
  const clipRef = useRef<{ start: number; end: number } | null>(null);
  const currentIdRef = useRef(videoId);
  const holdRef = useRef<Hold | null>(null);
  // Set by `pauseAt` on a video neither playing nor paused: a seek on a video never started plays it (and shows no
  // frame until it does), so once it plays, pause and go back to this time.
  const pauseOnStartRef = useRef<number | null>(null);
  const callbacks = useRef({ onReady, onTick, onClipEnd });
  useEffect(() => {
    callbacks.current = { onReady, onTick, onClipEnd };
  });
  // Re-applied on every play: loading another video can put YouTube back to normal speed.
  const rateRef = useRef(rate);
  useEffect(() => {
    rateRef.current = rate;
    if (readyRef.current) playerRef.current?.setPlaybackRate?.(rate);
  }, [rate]);

  const apply = (id: string, range?: { start: number; end: number }) => {
    endHold(holdRef);
    pauseOnStartRef.current = null;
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
    getPlaybackRate: () => playerRef.current?.getPlaybackRate?.() ?? 1,
    seekTo: (s) => {
      endHold(holdRef);
      pauseOnStartRef.current = null;
      clipRef.current = null;
      playerRef.current?.seekTo(s, true);
    },
    pauseAt: (s) => {
      const player = playerRef.current;
      if (!player || !readyRef.current) return;
      endHold(holdRef);
      clipRef.current = null;
      const state = player.getPlayerState();
      pauseOnStartRef.current = state === YT.PlayerState.PLAYING || state === YT.PlayerState.PAUSED ? null : s;
      if (state === YT.PlayerState.PLAYING) player.pauseVideo();
      player.seekTo(s, true);
    },
    toggle: () => {
      const player = playerRef.current;
      if (!player) return;
      endHold(holdRef);
      pauseOnStartRef.current = null;
      if (player.getPlayerState() === 1) player.pauseVideo();
      else player.playVideo();
    },
    playClip: (range) => apply(currentIdRef.current, range),
    load: (id, range) => apply(id, range),
    hold: (atSec, seconds) => {
      const player = playerRef.current;
      if (!player || !readyRef.current) return;
      endHold(holdRef);
      pauseOnStartRef.current = null;
      const timer = setTimeout(() => {
        const held = holdRef.current;
        holdRef.current = null;
        // Play on only if the viewer left it where it was held.
        if (held && player.getPlayerState() !== 1 && Math.abs(player.getCurrentTime() - held.atSec) < 0.5) player.playVideo();
      }, seconds * 1000);
      holdRef.current = { atSec, timer };
      player.pauseVideo();
      player.seekTo(atSec, true);
    },
  }));

  // YouTube takes these only when it creates the player, which happens once; a new video goes through the handle.
  const creationOptions = useEffectEvent(() => ({ controls, muted }));

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    const host = hostRef.current;
    const options = creationOptions();

    loadYouTubeApi().then(() => {
      if (cancelled || !host) return;
      const mount = document.createElement("div");
      host.appendChild(mount);
      playerRef.current = new YT.Player(mount, {
        videoId: currentIdRef.current,
        width: "100%",
        height: "100%",
        playerVars: {
          playsinline: 1,
          rel: 0,
          modestbranding: 1,
          origin: window.location.origin,
          ...(options.controls ? {} : { controls: 0, disablekb: 1, fs: 0, iv_load_policy: 3 }),
        },
        events: {
          onReady: () => {
            readyRef.current = true;
            if (options.muted) playerRef.current?.mute();
            playerRef.current?.setPlaybackRate?.(rateRef.current);
            callbacks.current.onReady?.(playerRef.current?.getDuration() ?? 0);
            const pending = pendingRef.current;
            pendingRef.current = null;
            if (pending) apply(pending.videoId, pending.range);
          },
          onStateChange: (e) => {
            if (e.data === YT.PlayerState.PLAYING && playerRef.current?.getPlaybackRate?.() !== rateRef.current) {
              playerRef.current?.setPlaybackRate?.(rateRef.current);
            }
            if (e.data === YT.PlayerState.CUED || e.data === YT.PlayerState.PLAYING) {
              const duration = playerRef.current?.getDuration() ?? 0;
              if (duration > 0) callbacks.current.onReady?.(duration);
            }
            // Pausing ends the clip, unless it is a hold on a drawing (the clip plays on after it).
            if (e.data === YT.PlayerState.PAUSED && !holdRef.current) clipRef.current = null;
            if (e.data === YT.PlayerState.PLAYING && holdRef.current) endHold(holdRef);
            // Once only: the next start is the viewer pressing play.
            const pauseAt = pauseOnStartRef.current;
            if (pauseAt !== null && (e.data === YT.PlayerState.PLAYING || e.data === YT.PlayerState.PAUSED)) {
              pauseOnStartRef.current = null;
              if (e.data === YT.PlayerState.PLAYING) {
                playerRef.current?.pauseVideo();
                playerRef.current?.seekTo(pauseAt, true);
              }
            }
          },
        },
      });

      timer = setInterval(() => {
        const player = playerRef.current;
        if (!player || !readyRef.current) return;
        const t = player.getCurrentTime();
        const state = player.getPlayerState();
        const playing = state === 1;
        // UNSTARTED (-1) and CUED (5) show the poster image.
        const started = state !== -1 && state !== 5 && state !== undefined;
        const clip = clipRef.current;
        if (clip && playing) {
          if (t >= clip.end) {
            player.pauseVideo();
            player.seekTo(clip.end, true);
            clipRef.current = null;
            callbacks.current.onClipEnd?.();
          } else if (t > clip.end + SEEK_AWAY_SECONDS || t < clip.start - SEEK_AWAY_SECONDS) {
            clipRef.current = null;
          }
        }
        callbacks.current.onTick?.(t, playing, started);
      }, 250);
    });

    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
      endHold(holdRef);
      playerRef.current?.destroy?.();
      playerRef.current = null;
      readyRef.current = false;
      if (host) host.innerHTML = "";
    };
  }, []);

  return (
    <div data-youtube-player className="relative aspect-video w-full overflow-hidden rounded-xl bg-black">
      <div ref={stageRef} className="absolute left-0 top-0 size-full origin-top-left">
        <div ref={hostRef} className="absolute inset-0 [&_iframe]:size-full" />
        {children}
      </div>
      {front}
    </div>
  );
}
