/**
 * What the Game view (`src/components/game-view.tsx`) works out on the page: one player's running and heat map
 * over the film, and the ring drawn at their feet. Pure. The screen is modelled on SoccerMap by
 * Ivan Chong (github.com/ivan-chongmx/SoccerMap), used with his permission; the heat map's blending is his.
 */
import { apply, FIELDS, type FieldId, type Mat3, type Vec2 } from "./field";
import type { Entry } from "./analytics";
import { isFollowed, type Followed, type ThrowOnField } from "./field-map";
import type { FieldSample } from "./field-metrics";
import type { ShotPart } from "./workload";

/** The heat map's cells along and across the field. */
export const HEAT_COLS = 32;
export const HEAT_ROWS = 12;

/** One part of the film as the field metrics route measured it. */
export type FilmPart = ShotPart & { samples: FieldSample[]; field: FieldId };

export interface PlayerTotals {
  distanceM: number;
  topSpeedMs: number | null;
  /** Seconds on the mapped field. */
  mappedSec: number;
  /** Samples in each cell of the field, row by row. */
  heat: number[];
}

/** One player's (or one unnamed track's) numbers added up over the parts of the film. */
export function playerTotals(parts: readonly FilmPart[], who: Followed): PlayerTotals {
  const out: PlayerTotals = { distanceM: 0, topSpeedMs: null, mappedSec: 0, heat: Array<number>(HEAT_COLS * HEAT_ROWS).fill(0) };
  for (const part of parts) {
    const field = FIELDS[part.field];
    const tracks = new Set<number>();
    for (const p of part.players) {
      if (!isFollowed(p, who)) continue;
      tracks.add(p.trackId);
      out.distanceM += p.distanceM;
      out.mappedSec += p.mappedSec;
      if (p.topSpeedMs !== null) out.topSpeedMs = Math.max(out.topSpeedMs ?? 0, p.topSpeedMs);
    }
    for (const s of part.samples) {
      for (const { trackId, at } of s.positions) {
        if (!tracks.has(trackId)) continue;
        const x = Math.floor((at[0] / field.length) * HEAT_COLS);
        const y = Math.floor((at[1] / field.width) * HEAT_ROWS);
        if (x >= 0 && x < HEAT_COLS && y >= 0 && y < HEAT_ROWS) out.heat[y * HEAT_COLS + x]! += 1;
      }
    }
  }
  return out;
}

/** The heat map as RGBA pixels, one per cell: each cell blended with its neighbours, see-through where nobody was. */
export function heatPixels(heat: readonly number[]): Uint8ClampedArray<ArrayBuffer> {
  const at = (x: number, y: number) =>
    heat[Math.min(HEAT_ROWS - 1, Math.max(0, y)) * HEAT_COLS + Math.min(HEAT_COLS - 1, Math.max(0, x))]!;
  const soft = heat.map((_, c) => {
    let sum = 0;
    for (const a of [-1, 0, 1]) for (const b of [-1, 0, 1]) sum += at((c % HEAT_COLS) + a, Math.floor(c / HEAT_COLS) + b) * (2 - Math.abs(a)) * (2 - Math.abs(b));
    return sum;
  });
  const most = Math.max(...soft, 1);
  const px = new Uint8ClampedArray(heat.length * 4);
  soft.forEach((v, c) => {
    const k = v / most;
    px.set([255, 90 + 150 * k, 30 + 60 * k, 235 * Math.sqrt(k)], c * 4);
  });
  return px;
}

/** The throws a player made that the field mapping covers, for drawing them. */
export function throwsOf(entries: readonly Pick<Entry, "from" | "kind" | "flight">[], id: string, mapped: ReadonlyMap<number, ThrowOnField>): { from: Vec2; to: Vec2; caught: boolean }[] {
  return entries.flatMap((e) => {
    const t = e.from === id && e.flight !== undefined && e.kind !== "pull" && e.kind !== "ignore" ? mapped.get(e.flight) : undefined;
    return t ? [{ from: t.from, to: t.to, caught: e.kind === "complete" || e.kind === "goal" }] : [];
  });
}

/** A ring's radius on the grass, metres. */
const RING_M = 0.8;
const RING_STEPS = 24;

/**
 * The ring around a player's feet, in picture coordinates (0 to 1): a circle on the grass seen through the field
 * mapping, so it lies flat the way the camera sees the field. `toField` maps the picture to the field and
 * `toPicture` back. Null where the mapping cannot place it.
 */
export function ringOnGrass(feet: Vec2, toField: Mat3, toPicture: Mat3): Vec2[] | null {
  const c = apply(toField, feet);
  if (!c) return null;
  const out: Vec2[] = [];
  for (let k = 0; k < RING_STEPS; k++) {
    const a = (2 * Math.PI * k) / RING_STEPS;
    const p = apply(toPicture, [c[0] + RING_M * Math.cos(a), c[1] + RING_M * Math.sin(a)]);
    if (!p) return null;
    out.push(p);
  }
  return out;
}

/**
 * The ring where the picture is not mapped: a flat oval at the feet, sized from how tall the person's box is (about
 * 1.8 m standing up). `aspect` is the picture's width over its height.
 */
export function ringFromBox([x, y, w, h]: readonly [number, number, number, number], aspect: number): Vec2[] {
  const r = (RING_M / 1.8) * h;
  return Array.from({ length: RING_STEPS }, (_, k) => {
    const a = (2 * Math.PI * k) / RING_STEPS;
    return [x + w / 2 + (r / aspect) * Math.cos(a), y + h + 0.35 * r * Math.sin(a)];
  });
}
