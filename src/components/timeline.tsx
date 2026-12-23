"use client";

import type { ReactNode } from "react";
import { formatTime } from "@/lib/clip-range";
import { assignLanes } from "@/lib/lanes";
import { rulerTicks, type PointSpan } from "@/lib/timeline";
import type { Clip } from "@/lib/types";
import { cn } from "@/lib/utils";
import { TAG_STYLES } from "@/components/tags";

interface Props {
  durationSec: number;
  nowSec: number;
  clips: Clip[];
  activeId: string | null;
  /** Start time marked with the hotkey, shown until the end is marked. */
  markStart: number | null;
  /** The stretches between marked goals, with the score during each (`pointSpans`). */
  points: PointSpan[];
  /** When each throw left the hand. */
  throwTimes: number[];
  onSeek: (seconds: number) => void;
  onPlayClip: (clip: Clip) => void;
  className?: string;
}

/** The height of one clip where clips overlap; a clip on its own takes the whole lane. */
const CLIP_HEIGHT = 14;
const LANE = 32;

function Lane({ label, height = LANE, className, children }: { label: string; height?: number; className?: string; children: ReactNode }) {
  return (
    <div className={cn("flex items-center", className)}>
      <span className="w-14 shrink-0 text-[0.8125rem] text-muted-foreground lg:w-[4.5rem]">{label}</span>
      <div className="relative flex-1 rounded-sm bg-muted" style={{ height }}>
        {children}
      </div>
    </div>
  );
}

/** The whole film as lanes against its clock: the points, every clip in its tag's colour (tap to play), the throws. */
export function Timeline({ durationSec, nowSec, clips, activeId, markStart, points, throwTimes, onSeek, onPlayClip, className }: Props) {
  if (!durationSec) return <div className={cn("skeleton h-20", className)} aria-hidden />;

  const lanes = assignLanes(clips.map((c) => ({ id: c.id, start: c.startSec, end: c.endSec })));
  const laneCount = Math.max(1, ...[...lanes.values()].map((l) => l + 1));
  const clipHeight = laneCount === 1 ? LANE - 8 : CLIP_HEIGHT;
  const pct = (s: number) => `${Math.min(100, Math.max(0, (s / durationSec) * 100))}%`;

  return (
    <section aria-label="Timeline" className={cn("isolate bg-float pt-1 pr-4 pb-3 pl-4", className)}>
      <div className="relative space-y-1">
        <div aria-hidden className="tnum relative ml-14 h-6 font-mono text-xs text-muted-foreground lg:ml-[4.5rem]">
          {rulerTicks(durationSec).map((t, k) => (
            // Every second time is left out on a phone, where they would run into each other.
            <span key={t} className={cn("absolute top-1 border-l border-border pl-1", k % 2 && "max-lg:hidden")} style={{ left: pct(t) }}>
              {formatTime(t)}
            </span>
          ))}
        </div>
        {points.length > 0 && (
          <Lane label="Points" className="max-lg:hidden">
            {points.map((p) => (
              <span
                key={p.startSec}
                className={cn(
                  "tnum absolute inset-y-1 overflow-hidden rounded-sm border-r-2 border-muted bg-foreground/10 px-2 font-mono text-xs leading-6 whitespace-nowrap text-muted-foreground",
                  nowSec >= p.startSec && nowSec < p.endSec && "bg-foreground/20 text-foreground",
                )}
                style={{ left: pct(p.startSec), width: pct(p.endSec - p.startSec) }}
              >
                {p.label}
              </span>
            ))}
          </Lane>
        )}
        <Lane label="Clips" height={laneCount * (clipHeight + 2) + 6}>
          {clips.map((clip) => {
            const pending = clip.status === "pending";
            return (
              <button
                key={clip.id}
                type="button"
                aria-label={`${pending ? "Draft clip" : "Clip"} ${formatTime(clip.startSec)} to ${formatTime(clip.endSec)}`}
                title={clip.note || undefined}
                onClick={() => onPlayClip(clip)}
                className={cn(
                  "absolute z-10 min-w-2 rounded-[3px] after:absolute after:-inset-1",
                  pending ? `border-2 border-dashed border-current ${TAG_STYLES[clip.tag].text}` : TAG_STYLES[clip.tag].fill,
                  clip.id === activeId && "outline-2 outline-offset-1 outline-foreground",
                )}
                style={{ left: pct(clip.startSec), width: pct(clip.endSec - clip.startSec), top: 4 + (lanes.get(clip.id) ?? 0) * (clipHeight + 2), height: clipHeight }}
              />
            );
          })}
        </Lane>
        {throwTimes.length > 0 && (
          <Lane label="Throws" className="max-lg:hidden">
            {throwTimes.map((t, k) => (
              <span key={k} className="absolute inset-y-2 w-px bg-muted-foreground" style={{ left: pct(t) }} />
            ))}
          </Lane>
        )}
        {/* Over every lane but under the clips, so a click anywhere seeks and a click on a clip plays it. */}
        <div
          role="slider"
          tabIndex={0}
          aria-label="Film timeline"
          aria-valuemin={0}
          aria-valuemax={Math.round(durationSec)}
          aria-valuenow={Math.round(nowSec)}
          aria-valuetext={formatTime(nowSec)}
          className="absolute inset-y-0 right-0 left-14 m-0! cursor-pointer touch-manipulation lg:left-[4.5rem]"
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            onSeek(((e.clientX - rect.left) / rect.width) * durationSec);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight") onSeek(Math.min(durationSec, nowSec + 5));
            if (e.key === "ArrowLeft") onSeek(Math.max(0, nowSec - 5));
          }}
        />
        <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 left-14 z-20 m-0! lg:left-[4.5rem]">
          {markStart !== null && (
            <div className="absolute inset-y-0 w-px bg-foreground/60" style={{ left: pct(markStart) }}>
              <span className="absolute top-0 left-0 rounded-r-sm bg-foreground px-1 text-xs font-medium text-background">In</span>
            </div>
          )}
          <div className="absolute inset-y-0 w-px bg-ring" style={{ left: pct(nowSec) }}>
            <span className="absolute top-0 left-1/2 size-0 -translate-x-1/2 border-x-[5px] border-t-[7px] border-x-transparent border-t-ring" />
          </div>
        </div>
      </div>
    </section>
  );
}
