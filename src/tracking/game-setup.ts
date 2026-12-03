/**
 * One-click setup for game film: the other team by shirt colour, and everyone off the mapped field hidden.
 *
 * Shirts: the tracker splits torso colours into two groups, A and B (`tracking-v1` track `team`), with a
 * colour and a confidence per track. In a game one team wears dark and the other light, so the coach marks
 * a whole group as the opponent at once. Only confident tracks are marked; the rest stay for the coach.
 *
 * Off the field: with the field mapped (`carryAnchors`), a track whose feet stay outside the field lines,
 * past a margin, in most of its mapped frames is someone on the sideline (bench, tents, spectators). This
 * goes by where people stand, not how they look, so a player standing still is never caught.
 */
import { apply, feet, type FieldSpec, type FrameMapping } from "./field";
import type { TrackingFrame } from "./schema";

export type ShirtGroup = "A" | "B";

/** Below this the tracker's shirt guess is a coin flip (bench people, shadows, far boxes); those are left. */
export const MIN_SHIRT_CONFIDENCE = 0.5;

interface HeaderTrack {
  track_id: number;
  team?: { label?: string; color_rgb?: number[]; confidence?: number } | null;
}

function headerTracks(header: Record<string, unknown>): HeaderTrack[] {
  return Array.isArray(header.tracks) ? (header.tracks as HeaderTrack[]) : [];
}

export interface ShirtGroupInfo {
  label: ShirtGroup;
  /** Mean shirt colour of the group's confident tracks, 0 to 255 per channel. */
  color: [number, number, number];
  /** Confident tracks in the group (the ones a click would mark). */
  tracks: number;
}

/** The two shirt groups as the tracker saw them; empty when the job did not split teams. */
export function shirtGroups(header: Record<string, unknown>): ShirtGroupInfo[] {
  const out: ShirtGroupInfo[] = [];
  for (const label of ["A", "B"] as const) {
    const mine = headerTracks(header).filter(
      (t) => t.team?.label === label && (t.team.confidence ?? 0) >= MIN_SHIRT_CONFIDENCE && t.team.color_rgb?.length === 3,
    );
    if (!mine.length) continue;
    const color = [0, 1, 2].map((i) => Math.round(mine.reduce((s, t) => s + t.team!.color_rgb![i]!, 0) / mine.length));
    out.push({ label, color: color as [number, number, number], tracks: mine.length });
  }
  return out.length === 2 ? out : [];
}

/** The confident tracks of one shirt group, leaving out `skip` (named tracks: the coach already said who). */
export function shirtTracks(header: Record<string, unknown>, label: ShirtGroup, skip: ReadonlySet<number> = new Set()): number[] {
  return headerTracks(header)
    .filter((t) => t.team?.label === label && (t.team.confidence ?? 0) >= MIN_SHIRT_CONFIDENCE && !skip.has(t.track_id))
    .map((t) => t.track_id)
    .sort((a, b) => a - b);
}

/**
 * The shirt group the coach marked as the other team, read back from the marks themselves so it holds after a
 * reload: the group with at least half its confident tracks marked (named tracks are skipped when marking, and
 * single boxes can be marked or unmarked by hand). Null when neither is.
 */
export function markedShirt(header: Record<string, unknown>, opponentTracks: readonly number[]): ShirtGroup | null {
  const marked = new Set(opponentTracks);
  let best: { label: ShirtGroup; share: number } | null = null;
  for (const label of ["A", "B"] as const) {
    const tracks = shirtTracks(header, label);
    if (!tracks.length) continue;
    const share = tracks.filter((t) => marked.has(t)).length / tracks.length;
    if (share >= 0.5 && (!best || share > best.share)) best = { label, share };
  }
  return best?.label ?? null;
}

/** Feet this far outside the field lines count as off it: room for cones off the paint and mapping error. */
export const OFF_FIELD_MARGIN_M = 3;
/** A track is off the field when its feet are off it in at least this share of its mapped frames. */
export const MIN_OFF_SHARE = 0.8;
/** Fewer mapped boxes than this say too little to hide someone. */
export const MIN_MAPPED_BOXES = 5;

/** Whether a point on the field (metres) is off it by more than the margin. */
export function offField(field: FieldSpec, [x, y]: [number, number], margin = OFF_FIELD_MARGIN_M): boolean {
  return x < -margin || x > field.length + margin || y < -margin || y > field.width + margin;
}

/**
 * Tracks whose feet stay off the field. `fieldOf` gives the field each mapping's anchor was clicked on
 * (null: skip that frame). Interpolated boxes and tracks in `skip` (named or already hidden) are left out.
 */
export function offFieldTracks(
  frames: readonly TrackingFrame[],
  mappings: readonly (FrameMapping | null)[],
  fieldOf: (anchorId: string) => FieldSpec | null,
  skip: ReadonlySet<number> = new Set(),
): { trackIds: number[]; judged: number } {
  const mapped = new Map<number, number>();
  const off = new Map<number, number>();
  frames.forEach((f, k) => {
    const m = mappings[k];
    const field = m ? fieldOf(m.anchorId) : null;
    if (!m || !field) return;
    for (const d of f.dets) {
      if (d.interp || skip.has(d.track_id)) continue;
      const p = apply(m.homography, feet(d.box));
      if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
      mapped.set(d.track_id, (mapped.get(d.track_id) ?? 0) + 1);
      if (offField(field, p)) off.set(d.track_id, (off.get(d.track_id) ?? 0) + 1);
    }
  });
  const judged = [...mapped].filter(([, n]) => n >= MIN_MAPPED_BOXES);
  return {
    trackIds: judged
      .filter(([id, n]) => (off.get(id) ?? 0) >= MIN_OFF_SHARE * n)
      .map(([id]) => id)
      .sort((a, b) => a - b),
    judged: judged.length,
  };
}
