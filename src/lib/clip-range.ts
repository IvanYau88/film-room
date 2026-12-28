/** Seconds to back up from the start of a spoken comment so the play itself is included. */
export const DRAFT_LEAD_SECONDS = 6;
export const MIN_CLIP_SECONDS = 3;
/** Seconds added on each side by the "make that clip longer" voice command. */
export const EXTEND_SECONDS = 3;

export interface ClipRange {
  start: number;
  end: number;
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Normalise a range: non-negative, at least MIN_CLIP_SECONDS long, inside the
 * film when its duration is known. Swapped endpoints are put in order. Everything is
 * rounded before the length is checked: ends rounded after it can come out too short.
 */
export function clampRange(range: ClipRange, duration?: number | null): ClipRange {
  let start = round(Math.max(0, Math.min(range.start, range.end)));
  let end = round(Math.max(0, range.start, range.end));
  const limit = duration && duration > 0 ? round(duration) : Infinity;

  end = Math.min(end, limit);
  start = Math.min(start, end);
  if (end - start < MIN_CLIP_SECONDS) {
    end = Math.min(round(start + MIN_CLIP_SECONDS), limit);
    start = Math.max(0, Math.min(start, round(end - MIN_CLIP_SECONDS)));
  }
  return { start, end };
}

/**
 * Range for a clip drafted from a spoken comment. The reviewer talks after the
 * play happened, so start backs up from where the comment began and end is
 * where the comment ended. If the video was paused while talking, both are the
 * same instant and the lead keeps the play in frame.
 */
export function draftRange(
  segmentStart: number,
  segmentEnd: number,
  duration?: number | null,
  lead: number = DRAFT_LEAD_SECONDS,
): ClipRange {
  return clampRange({ start: segmentStart - lead, end: Math.max(segmentStart, segmentEnd) }, duration);
}

/** "Make that clip longer": grow both sides. */
export function extendRange(range: ClipRange, duration?: number | null, by: number = EXTEND_SECONDS): ClipRange {
  return clampRange({ start: range.start - by, end: range.end + by }, duration);
}

/** Hotkey flow: `[` marks a start, `]` marks the end and yields a range. */
export function completeMark(markedStart: number | null, now: number, duration?: number | null): ClipRange {
  const start = markedStart ?? now - DRAFT_LEAD_SECONDS;
  return clampRange({ start, end: now }, duration);
}

export function formatTime(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

/** Parses "83", "1:23" or "1:02:03" into seconds; null when malformed. */
export function parseTime(input: string): number | null {
  const parts = input.trim().split(":");
  if (parts.length === 0 || parts.length > 3 || parts.some((p) => !/^\d+(\.\d+)?$/.test(p))) return null;
  return parts.reduce((total, part) => total * 60 + Number(part), 0);
}

export function formatRange(range: ClipRange): string {
  return `${formatTime(range.start)} - ${formatTime(range.end)}`;
}
