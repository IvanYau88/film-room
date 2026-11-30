"use client";

import { useEffect, useRef } from "react";
import { cropTransform } from "@/tracking/follow";
import type { Box } from "@/tracking/labels";
import { YouTubePlayer, type PlayerHandle } from "./youtube-player";

/**
 * How much larger than the loupe the second embed is laid out, so YouTube serves a sharp stream for the
 * small area it is zoomed into (the follow view's trick, `follow-frame.tsx`).
 */
const LOUPE_EMBED_SCALE = 6;
/** The loupe shows this many box heights around the person, within these limits (fractions of the frame). */
const AROUND_HEIGHTS = 1.6;
const MIN_SIZE = 0.03;
const MAX_SIZE = 0.5;

/** The square-ish patch of the frame (16:9 fractions, size as a share of each side) around a box. */
export function loupeCrop(box: Box): { x: number; y: number; size: number } {
  const [x, y, w, h] = box;
  const size = Math.min(MAX_SIZE, Math.max(MIN_SIZE, h * AROUND_HEIGHTS, w * AROUND_HEIGHTS * (9 / 16)));
  const clamp = (v: number) => Math.min(Math.max(v, 0), 1 - size);
  return { x: clamp(x + w / 2 - size / 2), y: clamp(y + h / 2 - size / 2), size };
}

/**
 * A magnified view of one person on the paused frame: a second, muted YouTube embed paused at the same
 * moment and zoomed in on their box. The video's own pixels cannot be read, so it is shown, not copied.
 * Kept mounted while the video is paused, so moving between boxes only moves the zoom.
 */
export function Loupe({
  videoId,
  atSec,
  box,
  className,
}: {
  videoId: string;
  atSec: number;
  box: Box | null;
  /** Where and how big: by default a corner of the video, away from the person. */
  className?: string;
}) {
  const player = useRef<PlayerHandle>(null);
  const stage = useRef<HTMLDivElement>(null);
  const shownAt = useRef<number | null>(null);

  // Pause the second embed on the same frame; retried until the player is ready.
  useEffect(() => {
    let tries = 0;
    const timer = setInterval(() => {
      const p = player.current;
      if (p && p.getDuration() > 0) {
        if (shownAt.current !== atSec || Math.abs(p.getTime() - atSec) > 0.05) {
          p.pauseAt(atSec);
          shownAt.current = atSec;
        }
        if (Math.abs(p.getTime() - atSec) <= 0.05 && !p.isPlaying()) clearInterval(timer);
      }
      if (++tries > 40) clearInterval(timer);
    }, 150);
    return () => clearInterval(timer);
  }, [atSec]);

  useEffect(() => {
    if (box && stage.current) stage.current.style.transform = cropTransform(loupeCrop(box), 1 / LOUPE_EMBED_SCALE);
  }, [box]);
  // In the corner away from the person, so it never covers them; on the left, below "Hide area".
  const right = box ? box[0] + box[2] / 2 < 0.5 : true;

  return (
    <div
      className={`pointer-events-none overflow-hidden bg-black ${
        className ??
        `absolute ${right ? "right-2 top-2" : "left-2 top-16"} z-[8] aspect-video w-[38%] rounded-lg border-2 border-white/80 shadow-xl`
      } transition-opacity ${box ? "opacity-100" : "opacity-0"}`}
      aria-hidden
    >
      <div
        ref={stage}
        className="absolute left-0 top-0 origin-top-left will-change-transform"
        style={{ width: `${LOUPE_EMBED_SCALE * 100}%`, height: `${LOUPE_EMBED_SCALE * 100}%` }}
      >
        <YouTubePlayer ref={player} videoId={videoId} controls={false} muted />
      </div>
      {box && <BoxOutline box={box} />}
    </div>
  );
}

/** The box itself inside the magnifier, so it is clear which of two close players the track is on. */
function BoxOutline({ box }: { box: Box }) {
  const crop = loupeCrop(box);
  const [x, y, w, h] = box;
  return (
    <div
      className="absolute rounded-[3px] border-2 border-coaching"
      style={{
        left: `${((x - crop.x) / crop.size) * 100}%`,
        top: `${((y - crop.y) / crop.size) * 100}%`,
        width: `${(w / crop.size) * 100}%`,
        height: `${(h / crop.size) * 100}%`,
      }}
    />
  );
}
