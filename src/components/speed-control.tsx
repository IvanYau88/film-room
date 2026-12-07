"use client";

import { storedSetting, useStoredSetting } from "./stored-setting";

/** Playback speeds offered, slowest first; YouTube supports each of these on every video. */
export const SPEEDS = [0.25, 0.5, 1] as const;
export type Speed = (typeof SPEEDS)[number];

/** The chosen speed, remembered per browser for every video (player pages and the review screen). */
export const speedSetting = storedSetting<Speed>(
  "film-room:speed",
  (raw) => (SPEEDS.find((s) => String(s) === raw) ?? 1) as Speed,
  (v) => (v === 1 ? null : String(v)),
);

export function useSpeed(): Speed {
  return useStoredSetting(speedSetting, 1)[0];
}

/** Slow motion: 0.25×, 0.5× or normal speed. */
export function SpeedControl() {
  const [speed, setSpeed] = useStoredSetting(speedSetting, 1);
  return (
    <div className="flex items-center gap-1 rounded-lg border border-line p-0.5 text-sm" role="group" aria-label="Speed">
      {SPEEDS.map((s) => (
        <button
          key={s}
          type="button"
          aria-pressed={speed === s}
          onClick={() => setSpeed(s)}
          className={`rounded-md px-2 py-1 font-medium tabular-nums transition-colors ${speed === s ? "bg-accent text-accent-ink" : "text-soft hover:text-ink"}`}
        >
          {s === 1 ? "1×" : `${s}×`}
        </button>
      ))}
    </div>
  );
}
