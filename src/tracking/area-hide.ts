import { apply, carryAnchors, feet, IDENTITY, type FieldAnchor } from "./field";
import type { TrackingFrame } from "./schema";

/** A rectangle on the picture, as fractions of the frame (x1 <= x2, y1 <= y2). */
export interface Area {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** A track is hidden when its feet are inside the area for at least this share of its boxes in the shot. */
export const MIN_INSIDE_SHARE = 0.5;
/** The drone's motion drifts when chained for long; past this the area is not carried further. */
export const MAX_AREA_CARRY_SEC = 120;

/**
 * Everyone whose feet stay inside a patch of ground for most of a shot: the coach drags `area` over the
 * sideline at file time `atT`, and the patch is carried through the drone's recorded motion to every frame
 * of the shot (`carryAnchors`, never across a cut), so people who come into view as it pans are caught too.
 * `frames` are the shot's frames in time order (every processed frame, with `cam`); tracks in `skip`
 * (named ones) are left alone. Without camera motion the patch stays where it is on the screen.
 */
export function tracksInArea(
  frames: TrackingFrame[],
  area: Area,
  atT: number,
  sceneCuts: readonly number[],
  skip: ReadonlySet<number> = new Set(),
): number[] {
  // The drag's frame is an "anchor" whose mapping is the identity: every frame maps to the picture at atT.
  const anchor: FieldAnchor = { id: "area", t: atT, field: "usau", points: [], homography: IDENTITY };
  const cameraMotion = frames.some((f) => f.cam != null);
  const mappings = carryAnchors(frames, [anchor], {
    sceneCuts,
    assumeStill: !cameraMotion,
    maxCarrySec: MAX_AREA_CARRY_SEC,
  });
  const inside = new Map<number, number>();
  const seen = new Map<number, number>();
  frames.forEach((f, k) => {
    const m = mappings[k];
    for (const d of f.dets) {
      if (d.interp || skip.has(d.track_id)) continue;
      seen.set(d.track_id, (seen.get(d.track_id) ?? 0) + 1);
      const p = m ? apply(m.homography, feet(d.box)) : null;
      if (p && p[0] >= area.x1 && p[0] <= area.x2 && p[1] >= area.y1 && p[1] <= area.y2) {
        inside.set(d.track_id, (inside.get(d.track_id) ?? 0) + 1);
      }
    }
  });
  return [...seen]
    .filter(([id, n]) => (inside.get(id) ?? 0) >= MIN_INSIDE_SHARE * n)
    .map(([id]) => id)
    .sort((a, b) => a - b);
}
