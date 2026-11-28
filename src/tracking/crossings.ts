/**
 * Crossings to check: moments two boxes overlapped (one player in front of the other) and came apart again,
 * when at least one of them is named. That is where a tracker most often swaps identities, so the coach checks
 * each just after the players separate and fixes a swap with "Swap here". Nothing here renames anyone.
 */
import { labelAt, type TrackLabel } from "./labels";
import type { TrackingFrame } from "./schema";

type Box = readonly [number, number, number, number];

/** Overlapping by this share of the smaller box: one player is (partly) in front of the other. */
export const CROSS_OVERLAP = 0.3;
/** Apart for this long after an overlap ends the crossing; a shorter gap is the same crossing flickering. */
export const APART_SEC = 0.5;
/** An overlap this short (two boxes brushing) is not worth checking. */
export const MIN_OVERLAP_SEC = 0.2;

export interface Crossing {
  /** The lower track id first. */
  a: number;
  b: number;
  /** Who each track is named as just after the crossing (file time), if anyone. */
  playerA: string | null;
  playerB: string | null;
  /** File time the boxes first overlapped and last overlapped. */
  startT: number;
  endT: number;
  /** File time to check: once the two are apart again. */
  checkT: number;
}

/** Share of the smaller box covered by the other. Boxes are [x, y, w, h]. */
export function overlapShare(p: Box, q: Box): number {
  const w = Math.min(p[0] + p[2], q[0] + q[2]) - Math.max(p[0], q[0]);
  const h = Math.min(p[1] + p[3], q[1] + q[3]) - Math.max(p[1], q[1]);
  if (w <= 0 || h <= 0) return 0;
  const smaller = Math.min(p[2] * p[3], q[2] * q[3]);
  return smaller > 0 ? (w * h) / smaller : 0;
}

/**
 * Crossings in the frames (file time, in order), leaving out hidden tracks and pairs where neither track is
 * named at the crossing. Ordered by time.
 */
export function findCrossings(
  frames: readonly TrackingFrame[],
  labels: TrackLabel[],
  hidden: ReadonlySet<number> = new Set(),
  overlap = CROSS_OVERLAP,
): Crossing[] {
  const open = new Map<string, { a: number; b: number; startT: number; endT: number }>();
  const done: Crossing[] = [];
  const close = (c: { a: number; b: number; startT: number; endT: number }, seenApartT: number) => {
    if (c.endT - c.startT < MIN_OVERLAP_SEC) return;
    const checkT = Math.max(seenApartT, c.endT + APART_SEC);
    const playerA = labelAt(labels, c.a, checkT)?.playerId ?? labelAt(labels, c.a, c.endT)?.playerId ?? null;
    const playerB = labelAt(labels, c.b, checkT)?.playerId ?? labelAt(labels, c.b, c.endT)?.playerId ?? null;
    if (!playerA && !playerB) return;
    done.push({ ...c, playerA, playerB, checkT });
  };
  for (const f of frames) {
    const dets = f.dets.filter((d) => !hidden.has(d.track_id));
    for (let i = 0; i < dets.length; i++) {
      for (let j = i + 1; j < dets.length; j++) {
        const [p, q] = dets[i]!.track_id < dets[j]!.track_id ? [dets[i]!, dets[j]!] : [dets[j]!, dets[i]!];
        if (overlapShare(p.box, q.box) < overlap) continue;
        const key = `${p.track_id}:${q.track_id}`;
        const c = open.get(key);
        if (c) c.endT = f.t;
        else open.set(key, { a: p.track_id, b: q.track_id, startT: f.t, endT: f.t });
      }
    }
    for (const [key, c] of open) {
      if (f.t - c.endT >= APART_SEC) {
        close(c, f.t);
        open.delete(key);
      }
    }
  }
  for (const c of open.values()) close(c, c.endT + APART_SEC);
  return done.sort((x, y) => x.startT - y.startT);
}
