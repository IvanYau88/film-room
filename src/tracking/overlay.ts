import { hiddenSet } from "./hidden";
import { labelAt, type Suggestion, type TrackEnds, type TrackLabel } from "./labels";
import type { TrackingFrame } from "./schema";
import type { OverlayFrame } from "./types";

/** Frames for the overlay: YouTube time, each box with its label or a suggested name. */
export function buildOverlayFrames(
  frames: TrackingFrame[],
  offsetSec: number,
  labels: TrackLabel[],
  suggestions: Map<number, Suggestion>,
  tracks: TrackEnds[],
  hidden: readonly number[] = [],
): OverlayFrame[] {
  const team = new Map(tracks.map((t) => [t.trackId, t.team]));
  const notPlayers = hiddenSet(hidden);
  return frames.map((f) => ({
    t: f.t + offsetSec,
    boxes: f.dets.filter((d) => !notPlayers.has(d.track_id)).map((d) => {
      const playerId = labelAt(labels, d.track_id, f.t)?.playerId ?? null;
      return {
        trackId: d.track_id,
        box: d.box,
        interp: d.interp === true,
        playerId,
        suggestion: playerId ? null : (suggestions.get(d.track_id) ?? null),
        team: team.get(d.track_id) ?? null,
      };
    }),
  }));
}

/** The frame to draw at YouTube time t: the nearest one, if it is within `maxGapSec`. */
export function frameAt(frames: OverlayFrame[], t: number, maxGapSec: number): OverlayFrame | null {
  let best: OverlayFrame | null = null;
  for (const f of frames) if (!best || Math.abs(f.t - t) < Math.abs(best.t - t)) best = f;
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
