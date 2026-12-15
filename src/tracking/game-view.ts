/**
 * What the Game view (`src/components/game-view.tsx`) works out on the page: one player's running and heat map
 * over the film, and the ring drawn at their feet. Pure. The screen is modelled on SoccerMap by
 * Ivan Chong (github.com/ivan-chongmx/SoccerMap), used with his permission; the heat map's blending is his.
 */
import { apply, type Mat3, type Vec2 } from "./field";
import { doubtfulThrow, summarize, type Entry } from "./analytics";
import { isFollowed, type Followed, type ThrowOnField } from "./field-map";
import { fieldPaths, playerStats, SAMPLE_HZ, type MetricsInput } from "./field-metrics";

/** The heat map's cells along and across the field. */
export const HEAT_COLS = 32;
export const HEAT_ROWS = 12;

/** At most two readings per second per player. Each carries increments, so a seek never needs a new request. */
type Reading = [atSec: number, distanceM: number, mappedSec: number, speedMs: number | null, heatCell: number | null];
export interface CardRun {
  trackId: number;
  playerId: string | null;
  readings: Reading[];
}

/** Server side. Split a path when the coach corrected an identity, before smoothing or crediting a run. */
export function cardRuns(input: MetricsInput, nameAt: (track: number, t: number) => string | null, offset: number): CardRun[] {
  const { paths, sampled } = fieldPaths(input);
  const { length, width } = input.field;
  const heat = new Map(sampled.map((s) => [s.t, s.at]));
  const runs: CardRun[] = [];
  for (const [trackId, path] of paths) {
    for (let start = 0; start < path.length;) {
      const playerId = nameAt(trackId, path[start]!.t);
      let end = start + 1;
      while (end < path.length && nameAt(trackId, path[end]!.t) === playerId) end++;
      const segment = path.slice(start, end);
      const buckets = new Map<number, Reading>();
      const at = (t: number) => {
        const k = Math.floor(t * SAMPLE_HZ);
        let r = buckets.get(k);
        if (!r) {
          r = [t + offset, 0, 0, null, null];
          buckets.set(k, r);
        }
        // Never show a partial bucket before the last measurement in it.
        r[0] = Math.max(r[0], t + offset);
        return r;
      };
      for (const { t } of segment) {
        const p = heat.get(t)?.get(trackId);
        if (!p) continue;
        const x = Math.floor(p[0] / length * HEAT_COLS), y = Math.floor(p[1] / width * HEAT_ROWS);
        if (x >= 0 && x < HEAT_COLS && y >= 0 && y < HEAT_ROWS) at(t)[4] = y * HEAT_COLS + x;
      }
      playerStats(segment, (t, metres, seconds, speed) => {
        const r = at(t);
        r[1] += metres;
        r[2] += seconds;
        if (speed !== null) r[3] = Math.max(r[3] ?? 0, speed);
      });
      const readings = [...buckets.values()].sort((a, b) => a[0] - b[0]);
      runs.push({ trackId, playerId, readings });
      start = end;
    }
  }
  return runs;
}

export interface PlayerTotals {
  distanceM: number;
  topSpeedMs: number | null;
  /** Seconds on the mapped field. */
  mappedSec: number;
  /** Samples in each cell of the field, row by row. */
  heat: number[];
}

/** Index the selected player's samples once, then read the timeline in either direction. */
export function playerReadings(runs: readonly CardRun[], who: Followed) {
  return runs.filter((r) => isFollowed(r, who)).flatMap((r) => r.readings).sort((a, b) => a[0] - b[0]);
}

export function playerTotals(readings: readonly Reading[], through = Infinity): PlayerTotals {
  const out: PlayerTotals = { distanceM: 0, topSpeedMs: null, mappedSec: 0, heat: Array<number>(HEAT_COLS * HEAT_ROWS).fill(0) };
  for (const [t, metres, seconds, speed, cell] of readings) {
    if (t > through) break;
    out.distanceM += metres;
    out.mappedSec += seconds;
    if (speed !== null) out.topSpeedMs = Math.max(out.topSpeedMs ?? 0, speed);
    if (cell !== null) out.heat[cell]!++;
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

/** Count a catch or turnover only when it happens, including after a seek back into a flight. */
export function playsThrough({ entries, cuts }: { entries: Entry[]; cuts: number[] }, through: number) {
  const ended = entries.filter((e) => e.end <= through);
  return { entries: ended, players: summarize(ended, cuts).players };
}

/** The throws a player made that the field mapping covers, for drawing them. */
export function throwsOf(entries: readonly (Pick<Entry, "from" | "kind" | "flight"> & { reason?: string })[], id: string, mapped: ReadonlyMap<number, ThrowOnField>): { from: Vec2; to: Vec2; caught: boolean }[] {
  return entries.flatMap((e) => {
    const t = e.from === id && e.flight !== undefined && !["pull", "ignore", "pickup", "stall"].includes(e.kind) && !doubtfulThrow(e.reason)
      ? mapped.get(e.flight) : undefined;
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
