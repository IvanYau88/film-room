"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api";
import { formatRange } from "@/lib/clip-range";
import type { Clip, Player } from "@/lib/types";
import { PlaybackClock } from "@/lib/playback-clock";
import { cropTransform, EMBED_SCALE, FollowCamera, FULL_FRAME, intoPlayerBox, playerBoxAt, playersInFrames, type Crop } from "@/tracking/follow";
import { contentRect } from "@/tracking/overlay";
import { discAt, type Throw } from "@/tracking/throws";
import type { OverlayFrame, TrackingRunInfo } from "@/tracking/types";
import { btn, btnPrimary } from "./ui";
import { YouTubePlayer, type PlayerHandle } from "./youtube-player";

/** The frames API serves at most 30 s per request. */
const FETCH_SEC = 25;

interface Props {
  filmId: string;
  youtubeId: string;
  run: TrackingRunInfo;
  clip: Clip;
  roster: Player[];
  /** The coach's copy of the original file, chosen on this device; never uploaded. */
  file: File | null;
  onPickFile: (file: File) => void;
  /** Disc flights, drawn with the boxes. */
  throws?: Throw[];
  onClose: () => void;
}

async function loadFrames(filmId: string, from: number, to: number): Promise<OverlayFrame[]> {
  const out: OverlayFrame[] = [];
  for (let a = from; a < to; a += FETCH_SEC) {
    const b = Math.min(to, a + FETCH_SEC);
    out.push(...(await api<{ frames: OverlayFrame[] }>(`/api/films/${filmId}/tracking/frames?from=${a}&to=${b}`)).frames);
  }
  return out.sort((x, y) => x.t - y.t);
}

/**
 * Follow-crop playback of one clip, zoomed onto a labelled player with a smoothed camera, boxes optional.
 * With the coach's own copy of the original file it plays that (the sharper option). Without it, the
 * YouTube embed is laid out large and scaled and moved inside the clipped frame instead, so the boxes
 * (given for the video) are moved into the 16:9 player box YouTube letterboxes the video in.
 */
export function FollowView({ filmId, youtubeId, run, clip, roster, file, onPickFile, throws = [], onClose }: Props) {
  const names = useMemo(() => new Map(roster.map((p) => [p.id, p.name])), [roster]);
  const [rawFrames, setFrames] = useState<OverlayFrame[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [playerId, setPlayerId] = useState<string | null>(null);
  const [follow, setFollow] = useState(true);
  const [showBoxes, setShowBoxes] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [mismatch, setMismatch] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const embedRef = useRef<PlayerHandle>(null);
  const embedClock = useMemo(() => new PlaybackClock(), []);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const clockRef = useRef({ t: clip.startSec, playing: false, last: 0 });
  const camera = useMemo(() => new FollowCamera(), []);
  const throwsRef = useRef(throws);
  const settings = useRef({ follow, showBoxes, playerId });
  useEffect(() => {
    settings.current = { follow, showBoxes, playerId };
    throwsRef.current = throws;
  });

  const url = useMemo(() => (file ? URL.createObjectURL(file) : null), [file]);
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);
  const embed = !url;
  const rect = useMemo(() => (embed ? contentRect(run.width, run.height) : { x: 0, y: 0, w: 1, h: 1 }), [embed, run.width, run.height]);
  const frames = useMemo(
    () =>
      rawFrames && (embed ? rawFrames.map((f) => ({ ...f, boxes: f.boxes.map((b) => ({ ...b, box: intoPlayerBox(b.box, rect) })) })) : rawFrames),
    [rawFrames, embed, rect],
  );

  useEffect(() => {
    let cancelled = false;
    loadFrames(filmId, clip.startSec - 1, clip.endSec + 1)
      .then((f) => {
        if (cancelled) return;
        setFrames(f);
        const present = playersInFrames(f);
        setPlayerId(clip.playerIds.find((id) => present.includes(id)) ?? present[0] ?? null);
      })
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : "Could not load tracking"));
    return () => {
      cancelled = true;
    };
  }, [filmId, clip.startSec, clip.endSec, clip.playerIds]);

  const options = useMemo(() => {
    const present = frames ? playersInFrames(frames) : [];
    return [...clip.playerIds.filter((id) => present.includes(id)), ...present.filter((id) => !clip.playerIds.includes(id))];
  }, [frames, clip.playerIds]);

  const fileTime = (yt: number) => yt - run.youtubeOffsetSec;

  const restart = () => {
    const v = videoRef.current;
    if (v) {
      v.currentTime = Math.max(0, fileTime(clip.startSec));
      void v.play().catch(() => setPlaying(false));
    } else if (embed) {
      embedRef.current?.load(youtubeId, { start: clip.startSec, end: clip.endSec });
    } else {
      clockRef.current = { t: clip.startSec, playing: true, last: performance.now() };
      setPlaying(true);
    }
    const id = settings.current.playerId;
    camera.reset(id && frames ? playerBoxAt(frames, id, clip.startSec) : null);
  };

  const toggle = () => {
    const v = videoRef.current;
    if (v) {
      if (v.paused) {
        if (v.currentTime + run.youtubeOffsetSec >= clip.endSec - 0.05) restart();
        else void v.play();
      } else v.pause();
      return;
    }
    if (embed) {
      const e = embedRef.current;
      if (e && !e.isPlaying() && e.getTime() >= clip.endSec - 0.1) restart();
      else e?.toggle();
      return;
    }
    const c = clockRef.current;
    if (!c.playing && c.t >= clip.endSec - 0.05) return restart();
    clockRef.current = { ...c, playing: !c.playing, last: performance.now() };
    setPlaying(!c.playing);
  };

  // The render loop: read the clock, move the camera, draw the boxes.
  useEffect(() => {
    if (!frames) return;
    let raf = 0;
    let lastNow = performance.now();
    const draw = (now: number) => {
      const dt = (now - lastNow) / 1000;
      lastNow = now;
      const v = videoRef.current;
      let yt: number;
      if (v) {
        yt = v.currentTime + run.youtubeOffsetSec;
        if (!v.paused && yt >= clip.endSec) {
          v.pause();
          v.currentTime = fileTime(clip.endSec);
        }
      } else if (embed) {
        const e = embedRef.current;
        const isPlaying = e?.isPlaying() ?? false;
        if (e) embedClock.observe(e.getTime(), isPlaying, e.getPlaybackRate(), now);
        yt = embedClock.timeAt(now);
      } else {
        const c = clockRef.current;
        if (c.playing) {
          c.t = Math.min(clip.endSec, c.t + (now - c.last) / 1000);
          c.last = now;
          if (c.t >= clip.endSec) {
            c.playing = false;
            setPlaying(false);
          }
        }
        yt = c.t;
      }
      const s = settings.current;
      const box = s.playerId ? playerBoxAt(frames, s.playerId, yt) : null;
      const crop: Crop = s.follow ? camera.update(box, dt) : FULL_FRAME;
      if (stageRef.current) stageRef.current.style.transform = cropTransform(crop, embed ? 1 / EMBED_SCALE : 1);

      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (canvas && ctx) {
        const w = canvas.clientWidth * devicePixelRatio;
        const h = canvas.clientHeight * devicePixelRatio;
        if (canvas.width !== Math.round(w) || canvas.height !== Math.round(h)) {
          canvas.width = Math.round(w);
          canvas.height = Math.round(h);
        }
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        const frame = nearest(frames, yt);
        if (frame && (s.showBoxes || (!v && !embed))) {
          // Drawn at screen resolution outside the zoomed layer, so lines and names stay sharp.
          const dpr = devicePixelRatio;
          const sx = (vx: number) => ((vx - crop.x) / crop.size) * canvas.width;
          const sy = (vy: number) => ((vy - crop.y) / crop.size) * canvas.height;
          ctx.font = `600 ${Math.round(12 * dpr)}px system-ui, sans-serif`;
          ctx.textBaseline = "bottom";
          for (const b of frame.boxes) {
            const [x, y, bw, bh] = b.box;
            const rx = sx(x);
            const ry = sy(y);
            const rw = sx(x + bw) - rx;
            const rh = sy(y + bh) - ry;
            const mine = b.playerId !== null && b.playerId === s.playerId;
            ctx.strokeStyle = mine ? "#4fc38a" : b.playerId ? "rgba(79,195,138,0.7)" : "rgba(255,255,255,0.75)";
            ctx.lineWidth = (mine ? 3 : 1.5) * dpr;
            if (!v && !embed) {
              ctx.fillStyle = mine ? "#4fc38a" : "rgba(255,255,255,0.55)";
              ctx.fillRect(rx, ry, rw, rh);
            }
            ctx.strokeRect(rx, ry, rw, rh);
            const name = b.playerId ? names.get(b.playerId) : undefined;
            if (name) {
              ctx.fillStyle = mine ? "#4fc38a" : "rgba(255,255,255,0.85)";
              ctx.fillText(name, rx, ry - 3 * dpr);
            }
          }
        }
        const disc = s.showBoxes || (!v && !embed) ? discAt(throwsRef.current, yt) : null;
        if (disc) {
          const dpr = devicePixelRatio;
          const px = ([x, y]: [number, number]): [number, number] => [
            ((rect.x + x * rect.w - crop.x) / crop.size) * canvas.width,
            ((rect.y + y * rect.h - crop.y) / crop.size) * canvas.height,
          ];
          ctx.strokeStyle = "rgba(255,214,10,0.8)";
          ctx.lineWidth = 2 * dpr;
          ctx.lineCap = "round";
          ctx.beginPath();
          disc.trail.map(px).forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
          ctx.stroke();
          const [dx, dy] = px(disc.xy);
          ctx.fillStyle = "#ffd60a";
          ctx.strokeStyle = "rgba(0,0,0,0.6)";
          ctx.beginPath();
          ctx.arc(dx, dy, 4.5 * dpr, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
    // fileTime only depends on the offset, which is part of `run`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frames, run.youtubeOffsetSec, clip.endSec, camera, names, embed, embedClock, rect]);

  // Play the clip from YouTube as soon as the tracking is in (the player holds this until it is ready).
  const started = useRef(false);
  useEffect(() => {
    if (embed && frames && !started.current) {
      started.current = true;
      restart();
    }
    // Once, when the frames first arrive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [embed, frames]);

  const onLoaded = () => {
    const v = videoRef.current;
    if (!v) return;
    const problems: string[] = [];
    if (Math.abs(v.duration - run.durationSec) > 2) {
      problems.push(`it is ${Math.round(v.duration)} s long, the tracked file ${Math.round(run.durationSec)} s`);
    }
    if (v.videoWidth && (v.videoWidth !== run.width || v.videoHeight !== run.height)) {
      problems.push(`it is ${v.videoWidth}x${v.videoHeight}, the tracked file ${run.width}x${run.height}`);
    }
    setMismatch(problems.length ? `This may not be ${run.sourceName}: ${problems.join("; ")}.` : null);
    restart();
  };

  const aspect = embed ? "16 / 9" : `${run.width} / ${run.height}`;
  return (
    <section aria-label="Follow player" className="rounded-xl border-2 border-turf bg-surface p-3">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold">
          Follow player <span className="font-normal text-soft">{formatRange({ start: clip.startSec, end: clip.endSec })}</span>
        </h2>
        <button type="button" className="text-sm font-medium text-soft hover:text-ink" onClick={onClose}>
          Close
        </button>
      </div>

      {error && (
        <p role="alert" className="mb-2 rounded-lg bg-negative-bg p-2 text-sm text-negative">
          {error}
        </p>
      )}
      {mismatch && (
        <p role="status" className="mb-2 rounded-lg bg-coaching-bg p-2 text-sm">
          {mismatch}
        </p>
      )}

      <div className="relative w-full overflow-hidden rounded-lg bg-black" style={{ aspectRatio: aspect }}>
        <div
          ref={stageRef}
          className={`absolute origin-top-left will-change-transform ${embed ? "pointer-events-none left-0 top-0" : "inset-0"}`}
          style={embed ? { width: `${EMBED_SCALE * 100}%`, height: `${EMBED_SCALE * 100}%` } : undefined}
        >
          {embed ? (
            <YouTubePlayer ref={embedRef} videoId={youtubeId} controls={false} onTick={(_t, p) => setPlaying(p)} />
          ) : (
            <video
              ref={videoRef}
              src={url ?? undefined}
              className="absolute inset-0 size-full"
              muted
              playsInline
              onLoadedMetadata={onLoaded}
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
            />
          )}
        </div>
        <canvas ref={canvasRef} className="absolute inset-0 size-full" />
        {!frames && !error && <p className="absolute inset-0 grid place-items-center text-sm text-white/80">Loading tracking...</p>}
        {frames && !playerId && (
          <p className="absolute inset-x-0 bottom-2 mx-auto w-fit rounded bg-black/70 px-2 py-1 text-xs text-white">
            Nobody in this clip has a name yet: pause the video above and click a player to name them.
          </p>
        )}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
        <button type="button" className={btnPrimary} onClick={toggle} disabled={!frames}>
          {playing ? "Pause" : "Play"}
        </button>
        <button type="button" className={btn} onClick={restart} disabled={!frames}>
          Restart
        </button>
        <label className="inline-flex items-center gap-1.5">
          <span className="sr-only">Player to follow</span>
          <select
            className="min-h-10 rounded-lg border border-line bg-surface px-2 text-base sm:text-sm"
            value={playerId ?? ""}
            onChange={(e) => setPlayerId(e.target.value || null)}
            disabled={options.length === 0}
          >
            {options.length === 0 && <option value="">No named players</option>}
            {options.map((id) => (
              <option key={id} value={id}>
                {names.get(id) ?? "Unknown"}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-flex items-center gap-1.5">
          <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />
          Follow
        </label>
        <label className="inline-flex items-center gap-1.5">
          <input type="checkbox" checked={showBoxes} onChange={(e) => setShowBoxes(e.target.checked)} />
          Boxes
        </label>
      </div>

      <div className="mt-2 text-xs text-soft">
        {url ? (
          <>Playing {file?.name} from this device. </>
        ) : (
          <>Playing from YouTube. For a sharper picture, choose your copy of {run.sourceName}; it stays on this device. </>
        )}
        <label className="cursor-pointer font-medium text-turf underline">
          {url ? "Choose another file" : "Choose the video file"}
          <input
            type="file"
            accept="video/*"
            className="sr-only"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onPickFile(f);
            }}
          />
        </label>
      </div>
    </section>
  );
}

function nearest(frames: OverlayFrame[], t: number): OverlayFrame | null {
  let lo = 0;
  let hi = frames.length - 1;
  if (hi < 0) return null;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid]!.t < t) lo = mid + 1;
    else hi = mid;
  }
  const a = frames[lo]!;
  const b = frames[lo - 1];
  const best = b && Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a;
  return Math.abs(best.t - t) <= 0.2 ? best : null;
}
