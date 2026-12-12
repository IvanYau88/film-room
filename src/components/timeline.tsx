"use client";

import { useRef } from "react";
import { formatTime } from "@/lib/clip-range";
import { assignLanes } from "@/lib/lanes";
import type { Clip } from "@/lib/types";
import { TAG_STYLES } from "@/components/tags";

interface Props {
  durationSec: number;
  nowSec: number;
  clips: Clip[];
  activeId: string | null;
  /** Start time marked with the hotkey, shown until the end is marked. */
  markStart: number | null;
  onSeek: (seconds: number) => void;
  onPlayClip: (clip: Clip) => void;
}

const LANE_HEIGHT = 14;

/** The film as a strip: every clip is a tag-colored segment you can tap to play. */
export function Timeline({ durationSec, nowSec, clips, activeId, markStart, onSeek, onPlayClip }: Props) {
  const trackRef = useRef<HTMLDivElement>(null);
  const lanes = assignLanes(clips.map((c) => ({ id: c.id, start: c.startSec, end: c.endSec })));
  const laneCount = Math.max(1, ...[...lanes.values()].map((l) => l + 1));
  const height = laneCount * LANE_HEIGHT + 16;
  const pct = (s: number) => `${Math.min(100, Math.max(0, (s / durationSec) * 100))}%`;

  if (!durationSec) {
    return <div className="skeleton h-10 rounded-lg" aria-hidden />;
  }

  return (
    <div>
      <div
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label="Film timeline"
        aria-valuemin={0}
        aria-valuemax={Math.round(durationSec)}
        aria-valuenow={Math.round(nowSec)}
        aria-valuetext={formatTime(nowSec)}
        className="relative cursor-pointer touch-manipulation overflow-hidden rounded-lg bg-muted"
        style={{ height }}
        onClick={(e) => {
          const rect = trackRef.current!.getBoundingClientRect();
          onSeek(((e.clientX - rect.left) / rect.width) * durationSec);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") onSeek(Math.min(durationSec, nowSec + 5));
          if (e.key === "ArrowLeft") onSeek(Math.max(0, nowSec - 5));
        }}
      >
        {clips.map((clip) => {
          const lane = lanes.get(clip.id) ?? 0;
          const left = (clip.startSec / durationSec) * 100;
          const width = Math.max(((clip.endSec - clip.startSec) / durationSec) * 100, 0.6);
          return (
            <button
              key={clip.id}
              type="button"
              aria-label={`${clip.status === "pending" ? "Draft clip" : "Clip"} ${formatTime(clip.startSec)} to ${formatTime(clip.endSec)}`}
              onClick={(e) => {
                e.stopPropagation();
                onPlayClip(clip);
              }}
              className={`absolute rounded-sm ${TAG_STYLES[clip.tag].fill} ${clip.id === activeId ? "ring-2 ring-foreground" : ""} ${
                clip.status === "pending" ? "opacity-60 [background-image:repeating-linear-gradient(135deg,transparent_0_3px,rgb(255_255_255/0.55)_3px_5px)]" : ""
              }`}
              style={{ left: `${left}%`, width: `${width}%`, top: 8 + lane * LANE_HEIGHT, height: LANE_HEIGHT - 3 }}
            />
          );
        })}
        {markStart !== null && (
          <div aria-hidden className="absolute inset-y-0 w-0.5 bg-foreground/60" style={{ left: pct(markStart) }}>
            <span className="absolute -top-0 left-0.5 rounded-br bg-foreground px-1 text-[11px] font-semibold text-background">In</span>
          </div>
        )}
        <div aria-hidden className="pointer-events-none absolute inset-y-0 w-0.5 bg-foreground" style={{ left: pct(nowSec) }}>
          <span className="absolute -top-0.5 -left-1 size-2.5 rounded-full bg-foreground" />
        </div>
      </div>
      <div className="tnum mt-1 flex justify-between font-mono text-xs text-muted-foreground">
        <span>{formatTime(nowSec)}</span>
        <span>{formatTime(durationSec)}</span>
      </div>
    </div>
  );
}
