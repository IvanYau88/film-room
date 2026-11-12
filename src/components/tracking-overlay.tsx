"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api";
import { contentRect, frameAt } from "@/tracking/overlay";
import { discAt, type Throw } from "@/tracking/throws";
import type { OverlayBox, OverlayFrame, TrackingRunInfo } from "@/tracking/types";
import type { Player } from "@/lib/types";

/** Frames are fetched in windows of this many seconds around the paused position. */
const WINDOW_SEC = 6;

interface Props {
  filmId: string;
  run: TrackingRunInfo;
  roster: Player[];
  nowSec: number;
  /** Boxes are drawn only while paused: the player reports its time four times a second. */
  paused: boolean;
  selectedTrack: number | null;
  /** A track "Find all" is asking about: picked out with the player's name as a question. */
  spotlight?: { trackId: number; name: string } | null;
  /** Bumped after a label changes, so cached frames are fetched again. */
  version: number;
  /** Disc flights, drawn as a dot with a short trail while the disc is in the air. */
  throws?: Throw[];
  onSelect: (box: OverlayBox, t: number) => void;
}

/** Tracked boxes over the paused video; clicking one asks who it is (coach-only). */
export function TrackingOverlay({
  filmId,
  run,
  roster,
  nowSec,
  paused,
  selectedTrack,
  spotlight = null,
  version,
  throws = [],
  onSelect,
}: Props) {
  // Cached windows belong to one set of labels and one offset; a change starts a fresh cache.
  const cacheKey = `${run.id}:${run.youtubeOffsetSec}:${version}`;
  const [cache, setCache] = useState<{ key: string; windows: Map<number, OverlayFrame[]> }>({ key: "", windows: new Map() });
  const [error, setError] = useState<string | null>(null);
  const loading = useRef(new Set<string>());
  const names = useMemo(() => new Map(roster.map((p) => [p.id, p.name])), [roster]);
  const windows = cache.key === cacheKey ? cache.windows : null;

  const windowStart = Math.floor(nowSec / WINDOW_SEC) * WINDOW_SEC;
  useEffect(() => {
    const id = `${cacheKey}@${windowStart}`;
    if (!paused || windows?.has(windowStart) || loading.current.has(id)) return;
    loading.current.add(id);
    const from = windowStart - 1;
    const to = windowStart + WINDOW_SEC + 1;
    api<{ frames: OverlayFrame[] }>(`/api/films/${filmId}/tracking/frames?from=${from}&to=${to}`)
      .then(({ frames }) => {
        setError(null);
        setCache((c) => ({
          key: cacheKey,
          windows: new Map(c.key === cacheKey ? c.windows : []).set(windowStart, frames),
        }));
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not load tracking"))
      .finally(() => loading.current.delete(id));
  }, [paused, windowStart, windows, filmId, cacheKey]);

  if (!paused) return null;
  const frame = frameAt(windows?.get(windowStart) ?? [], nowSec, 0.75 / run.processFps + 0.05);
  const rect = contentRect(run.width, run.height);
  const disc = discAt(throws, nowSec);

  return (
    <div className="pointer-events-none absolute inset-0" aria-label="Tracked players">
      {error ? (
        <p className="absolute left-2 top-2 z-10 rounded bg-black/70 px-2 py-1 text-xs text-white" role="status">
          {error}
        </p>
      ) : (
        frame &&
        frame.boxes.length > 0 &&
        selectedTrack === null && (
          <p className="absolute left-2 top-2 z-10 rounded bg-black/60 px-2 py-1 text-xs text-white">
            Click a player to name them
          </p>
        )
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
        {frame?.boxes.map((b) => {
          const [x, y, w, h] = b.box;
          const name = b.playerId ? names.get(b.playerId) : undefined;
          const asked = !name && spotlight?.trackId === b.trackId ? spotlight.name : undefined;
          const guess = asked ?? (!name && b.suggestion ? names.get(b.suggestion.playerId) : undefined);
          const other = !asked && guess && b.suggestion?.alternative ? names.get(b.suggestion.alternative.playerId) : undefined;
          const selected = b.trackId === selectedTrack || asked !== undefined;
          const tone = name
            ? "border-accent bg-accent/10"
            : guess
              ? "border-dashed border-coaching"
              : "border-white/80";
          const label = name ?? (guess ? (other ? `${guess} or ${other}?` : `${guess}?`) : null);
          // A box at the frame's edge (a player walking in or out) keeps its tag inside the picture.
          const tagAt = x + w / 2 > 0.9 ? "right-0" : x + w / 2 < 0.1 ? "left-0" : "left-1/2 -translate-x-1/2";
          return (
            <button
              key={b.trackId}
              type="button"
              onClick={() => onSelect(b, frame.t)}
              title={name ? `${name} (track ${b.trackId})` : `Who is this? (track ${b.trackId})`}
              aria-label={name ? `${name}, track ${b.trackId}` : `Unnamed player, track ${b.trackId}`}
              aria-pressed={selected}
              className={`pointer-events-auto absolute rounded-[3px] border-2 ${tone} ${
                selected ? (asked ? "outline-2 outline-offset-2 outline-coaching" : "outline-2 outline-offset-2 outline-white") : ""
              } ${b.interp ? "opacity-60" : ""} cursor-pointer transition-[outline] hover:outline-2 hover:outline-offset-1 hover:outline-white/70`}
              // A minimum hit size, centred on the box, so far players stay clickable. Named and selected
              // boxes sit on top so their name tags are not hidden under a neighbour.
              style={{
                left: `calc(${(x + w / 2) * 100}% - max(${(w / 2) * 100}%, 7px))`,
                top: `calc(${(y + h / 2) * 100}% - max(${(h / 2) * 100}%, 10px))`,
                width: `max(${w * 100}%, 14px)`,
                height: `max(${h * 100}%, 20px)`,
                zIndex: selected ? 3 : label ? 2 : 1,
              }}
            >
              {label && (
                <span
                  className={`absolute bottom-full ${tagAt} mb-0.5 whitespace-nowrap rounded px-1 text-[11px] font-semibold leading-4 ${
                    name ? "bg-accent text-accent-ink" : "bg-coaching text-black"
                  }`}
                >
                  {label}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
