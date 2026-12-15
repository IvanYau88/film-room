import { anchorField, type FieldAnchor, type Mat3, type Vec2 } from "./field";
import { projectFieldLines } from "./field-load";
import type { Team } from "./field-metrics";

/**
 * Field mappings of a stretch of video for drawing the lines while it plays (`.../field/mappings`): each
 * processed frame's time (YouTube seconds, ascending), its frame-to-field mapping (null where no anchor
 * reaches) and the anchor it came from (an index into `anchors`, -1 with no mapping).
 */
export interface LiveMappings {
  t: number[];
  h: (Mat3 | null)[];
  a: number[];
  anchors: Pick<FieldAnchor, "id" | "field" | "size">[];
  /** The film's two shirt colours as the tracker read them (the Game view's rings). */
  colors: Partial<Record<Team, [number, number, number]>>;
}

/** The processed frame nearest `at`, within `maxGapSec`; -1 when none is that close. */
export function frameIndexAt(times: readonly number[], at: number, maxGapSec: number): number {
  let lo = 0;
  let hi = times.length - 1;
  if (hi < 0) return -1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid]! < at) lo = mid + 1;
    else hi = mid;
  }
  let best = lo;
  if (lo > 0 && Math.abs(times[lo - 1]! - at) <= Math.abs(times[lo]! - at)) best = lo - 1;
  return Math.abs(times[best]! - at) <= maxGapSec ? best : -1;
}

/** The field lines (normalized picture coordinates) at `at`, or null where the picture is not mapped. */
export function linesAt(m: LiveMappings, at: number, maxGapSec: number): [Vec2, Vec2][] | null {
  const k = frameIndexAt(m.t, at, maxGapSec);
  const h = k >= 0 ? m.h[k] : null;
  const anchor = k >= 0 ? m.anchors[m.a[k]!] : undefined;
  if (!h || !anchor) return null;
  return projectFieldLines({ homography: h, anchorId: anchor.id, carrySec: 0 }, anchorField(anchor));
}
