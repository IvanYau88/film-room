import { hiddenSet } from "./hidden";
import { labelAt, type Box, type Suggestion, type TrackSpan, type TrackLabel } from "./labels";
import type { TrackingFrame } from "./schema";
import type { OverlayBox, OverlayFrame } from "./types";

/** Frames for the overlay: YouTube time, each box with its label or a suggested name, and opponents marked. */
export function buildOverlayFrames(
  frames: TrackingFrame[],
  offsetSec: number,
  labels: TrackLabel[],
  suggestions: Map<number, Suggestion>,
  tracks: readonly TrackSpan[],
  hidden: readonly number[] = [],
  opponents: readonly number[] = [],
  /** Per frame (file time): who is in play there (`inPlayByFrame`); a frame not in it cannot be judged. */
  inPlay?: ReadonlyMap<number, ReadonlySet<number>>,
): OverlayFrame[] {
  const team = new Map(tracks.map((t) => [t.trackId, t.team]));
  const notPlayers = hiddenSet(hidden);
  const theirs = new Set(opponents);
  return frames.map((f) => {
    const playing = inPlay?.get(f.t);
    return {
      t: f.t + offsetSec,
      boxes: f.dets.filter((d) => !notPlayers.has(d.track_id)).map((d) => {
        const playerId = labelAt(labels, d.track_id, f.t)?.playerId ?? null;
        const opponent = theirs.has(d.track_id);
        return {
          trackId: d.track_id,
          box: d.box,
          interp: d.interp === true,
          playerId,
          suggestion: playerId || opponent ? null : (suggestions.get(d.track_id) ?? null),
          team: team.get(d.track_id) ?? null,
          opponent,
          ...(playing && !playing.has(d.track_id) ? { offField: true } : {}),
          ...(d.outline ? { outline: d.outline } : {}),
        };
      }),
    };
  });
}

/** First index in time-ordered `frames` with `t >= target`. */
function lowerBound(frames: readonly OverlayFrame[], target: number): number {
  let lo = 0;
  let hi = frames.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid]!.t < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The frame to draw at YouTube time t: the nearest one, if it is within `maxGapSec`. */
export function frameAt(frames: OverlayFrame[], t: number, maxGapSec: number): OverlayFrame | null {
  if (frames.length === 0) return null;
  const idx = lowerBound(frames, t);
  const a = idx > 0 ? frames[idx - 1]! : null;
  const b = idx < frames.length ? frames[idx]! : null;
  const best = a && b ? (t - a.t <= b.t - t ? a : b) : (a ?? b);
  return best && Math.abs(best.t - t) <= maxGapSec ? best : null;
}

/**
 * Where the video picture sits inside a 16:9 player, as fractions of the player: YouTube letterboxes
 * (or pillarboxes) footage of any other shape.
 */
export function contentRect(width: number, height: number, playerAspect = 16 / 9): { x: number; y: number; w: number; h: number } {
  const aspect = width / height;
  if (aspect >= playerAspect) {
    const h = playerAspect / aspect;
    return { x: 0, y: (1 - h) / 2, w: 1, h };
  }
  const w = aspect / playerAspect;
  return { x: (1 - w) / 2, y: 0, w, h: 1 };
}

/**
 * Boxes at YouTube time t while the video plays: each track's box slid between the frames on either side of t,
 * so boxes move smoothly between the tracker's frames. A track in only one of the two keeps that frame's box.
 * Null when no frame is within `maxGapSec` (a gap in the tracking, or frames not loaded yet).
 */
export function boxesAt(frames: readonly OverlayFrame[], t: number, maxGapSec: number): OverlayFrame | null {
  if (frames.length === 0) return null;
  const idx = lowerBound(frames, t);
  const exact = idx < frames.length && frames[idx]!.t === t ? frames[idx]! : null;
  let before: OverlayFrame | null = exact ?? (idx > 0 ? frames[idx - 1]! : null);
  let after: OverlayFrame | null = exact ?? (idx < frames.length ? frames[idx]! : null);
  const near = (f: OverlayFrame | null) => f !== null && Math.abs(f.t - t) <= maxGapSec;
  if (!near(before)) before = null;
  if (!near(after)) after = null;
  if (!before || !after || before === after || after.t - before.t > 2 * maxGapSec) {
    const only = before && after ? (t - before.t <= after.t - t ? before : after) : (before ?? after);
    return only ? { t, boxes: only.boxes } : null;
  }
  const k = (t - before.t) / (after.t - before.t);
  const next = new Map(after.boxes.map((b) => [b.trackId, b]));
  const boxes = before.boxes.map((b) => {
    const n = next.get(b.trackId);
    if (!n) return k < 0.5 ? b : null;
    const box = b.box.map((v, i) => v + (n.box[i]! - v) * k) as typeof b.box;
    // The outline morphs from this frame's shape to the next one's, so it flows rather than jumping halfway.
    const shape = b.outline && n.outline ? { outline: b.outline, outlineTo: n.outline, outlineK: k } : {};
    return { ...(k < 0.5 ? b : n), box, ...shape };
  });
  const seen = new Set(before.boxes.map((b) => b.trackId));
  for (const n of after.boxes) if (!seen.has(n.trackId) && k >= 0.5) boxes.push(n);
  return { t, boxes: boxes.filter((b): b is NonNullable<typeof b> => b !== null) };
}

/**
 * Overlay frames as sent over the wire: what is the same for a track on every frame (team, opponent,
 * suggested name) is sent once, player ids once each, and each box as a short array. A 30 s window of a
 * busy film is a few hundred kB this way instead of well over 1 MB. `unpackOverlayFrames` restores it.
 */
export interface PackedOverlay {
  /** Player ids, referred to by index from the boxes. */
  players: string[];
  /** Per track: team, opponent, suggestion. */
  tracks: Record<string, [OverlayBox["team"], boolean, Suggestion | null]>;
  /**
   * Each frame: t and its boxes as [trackId, x, y, w, h, interp (0/1), player index or -1, off the field (0/1)],
   * then the outline when outlines were asked for and the box has one.
   */
  frames: [number, PackedBox[]][];
}

type PackedBox = [number, number, number, number, number, number, number, number] | [number, number, number, number, number, number, number, number, string];

/** Boxes are fractions of the frame: 4 decimals is a fifth of a pixel at 1080p. */
const round4 = (v: number) => Math.round(v * 1e4) / 1e4;

/** `outlines`: send each box's outline too (several times the size, so only when the overlay draws them). */
export function packOverlayFrames(frames: readonly OverlayFrame[], outlines = false): PackedOverlay {
  const players: string[] = [];
  const playerIndex = new Map<string, number>();
  const tracks: PackedOverlay["tracks"] = {};
  const out: PackedOverlay["frames"] = frames.map((f) => [
    f.t,
    f.boxes.map((b) => {
      // The suggestion is null on boxes that carry a name, so keep the first non-null one for the track.
      const known = tracks[b.trackId];
      if (!known) tracks[b.trackId] = [b.team, b.opponent, b.suggestion];
      else if (!known[2] && b.suggestion) known[2] = b.suggestion;
      let p = -1;
      if (b.playerId) {
        p = playerIndex.get(b.playerId) ?? players.length;
        if (p === players.length) {
          players.push(b.playerId);
          playerIndex.set(b.playerId, p);
        }
      }
      const [x, y, w, h] = b.box;
      const packed: PackedBox = [b.trackId, round4(x), round4(y), round4(w), round4(h), b.interp ? 1 : 0, p, b.offField ? 1 : 0];
      return outlines && b.outline ? [...packed, b.outline] : packed;
    }),
  ]);
  return { players, tracks, frames: out };
}

export function unpackOverlayFrames(packed: PackedOverlay): OverlayFrame[] {
  return packed.frames.map(([t, boxes]) => ({
    t,
    boxes: boxes.map(([trackId, x, y, w, h, interp, p, off, outline]) => {
      const [team, opponent, suggestion] = packed.tracks[trackId] ?? [null, false, null];
      const playerId = p >= 0 ? (packed.players[p] ?? null) : null;
      return {
        trackId,
        box: [x, y, w, h] as Box,
        interp: interp === 1,
        playerId,
        suggestion: playerId || opponent ? null : suggestion,
        team,
        opponent,
        ...(off === 1 ? { offField: true } : {}),
        ...(outline ? { outline } : {}),
      };
    }),
  }));
}
