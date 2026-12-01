import type { FrameMapping } from "./field";

/** A stretch of the film no accepted anchor reaches, so its players are not on the field. */
export interface FieldGap {
  /** File time of the first and last unmapped frames. */
  start: number;
  end: number;
  /** A proposed anchor (venue matching) waits inside it: accepting it may fill the gap. */
  proposed: boolean;
}

export interface FieldCoverage {
  gaps: FieldGap[];
  /** Share of processed frames with a field mapping. */
  mappedShare: number;
}

/** Shorter unmapped runs are left out: a frame or two lost at a cut is not worth anchoring. */
export const MIN_GAP_SEC = 5;

/**
 * The film's unmapped stretches, from each processed frame's carried mapping (`carryAnchors`), in time
 * order. A gap never spans a scene cut, since each shot needs its own anchor.
 */
export function fieldGaps(
  frames: readonly { t: number }[],
  mappings: readonly (FrameMapping | null)[],
  sceneCuts: readonly number[],
  proposedTimes: readonly number[],
  minSec = MIN_GAP_SEC,
): FieldCoverage {
  const cuts = [...sceneCuts].sort((a, b) => a - b);
  const shotOf = (t: number) => {
    let n = 0;
    while (n < cuts.length && cuts[n]! <= t) n++;
    return n;
  };
  const gaps: FieldGap[] = [];
  let mapped = 0;
  let open: { start: number; end: number; shot: number } | null = null;
  const close = () => {
    if (open && open.end - open.start >= minSec) {
      const { start, end } = open;
      gaps.push({ start, end, proposed: proposedTimes.some((t) => t >= start && t <= end) });
    }
    open = null;
  };
  for (const [k, f] of frames.entries()) {
    if (mappings[k]) {
      mapped++;
      close();
      continue;
    }
    const shot = shotOf(f.t);
    if (open && open.shot !== shot) close();
    if (open) open.end = f.t;
    else open = { start: f.t, end: f.t, shot };
  }
  close();
  return { gaps, mappedShare: frames.length ? mapped / frames.length : 0 };
}
