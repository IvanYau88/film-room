import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Vec2 } from "./field";
import { MAX_SPEED_MS, MAX_SPEED_RES_M, playerStats, type PathPoint } from "./field-metrics";

// Property tests for bugs fixed in the field numbers: each states the rule the fix set, for any path.

const HZ = 15;

/** One player's straight run: where it starts, its velocity and how many frames it lasts. */
const run = fc.record({
  speed: fc.double({ min: 0, max: 7, noNaN: true }),
  heading: fc.double({ min: 0, max: 2 * Math.PI, noNaN: true }),
  frames: fc.integer({ min: 20, max: 90 }),
  // Where the next run starts from this one's end: far enough that one frame cannot cover it.
  jumpM: fc.double({ min: 2, max: 40, noNaN: true }),
  jumpHeading: fc.double({ min: 0, max: 2 * Math.PI, noNaN: true }),
});

/** A track that follows each run in turn, jumping from one to the next between two frames (an identity swap). */
function trackOver(runs: { speed: number; heading: number; frames: number; jumpM: number; jumpHeading: number }[]): PathPoint[] {
  const path: PathPoint[] = [];
  let at: Vec2 = [50, 18];
  let frame = 0;
  for (const r of runs) {
    const step: Vec2 = [(Math.cos(r.heading) * r.speed) / HZ, (Math.sin(r.heading) * r.speed) / HZ];
    for (let k = 0; k < r.frames; k++) {
      path.push({ t: frame++ / HZ, p: [at[0] + step[0] * k, at[1] + step[1] * k] });
    }
    const end = path.at(-1)!.p;
    at = [end[0] + Math.cos(r.jumpHeading) * r.jumpM, end[1] + Math.sin(r.jumpHeading) * r.jumpM];
  }
  return path;
}

describe("top speed and distance when a track jumps onto another player", () => {
  // d3e5d1e: 7.5 and 8.9 m/s top speeds on the 10/26 and 11/9 practices were a track jumping to someone else,
  // spread over its neighbours by the smoothing. A jump is never running, however the runs around it go.
  it("reads no speed faster than the fastest real run, and counts the jump as no distance", () => {
    fc.assert(
      fc.property(fc.array(run, { minLength: 1, maxLength: 4 }), (runs) => {
        const stats = playerStats(trackOver(runs));
        const fastest = Math.max(...runs.map((r) => r.speed));
        const ran = runs.reduce((s, r) => s + (r.speed * (r.frames - 1)) / HZ, 0);
        expect(stats.jumps).toBe(runs.length - 1);
        if (stats.topSpeedMs !== null) expect(stats.topSpeedMs).toBeLessThanOrEqual(fastest + 1e-6);
        expect(stats.distanceM).toBeLessThanOrEqual(ran + 1e-6);
      }),
    );
  });

  // REVIEW.md 10: whatever the boxes do, a top speed faster than anyone runs never reaches the coach.
  it("never reports a top speed over the limit, or a negative or unreal number, for any path at all", () => {
    const anyPath = fc
      .array(fc.tuple(fc.double({ min: 0.01, max: 2, noNaN: true }), fc.double({ min: -20, max: 120, noNaN: true }), fc.double({ min: -20, max: 60, noNaN: true })), { maxLength: 80, size: "max" })
      .map((steps) => {
        let t = 0;
        return steps.map(([dt, x, y]): PathPoint => ({ t: (t += dt), p: [x, y] }));
      });
    fc.assert(
      fc.property(anyPath, (path) => {
        const stats = playerStats(path);
        if (stats.topSpeedMs !== null) {
          expect(stats.topSpeedMs).toBeGreaterThanOrEqual(0);
          expect(stats.topSpeedMs).toBeLessThanOrEqual(MAX_SPEED_MS);
        }
        expect(stats.distanceM).toBeGreaterThanOrEqual(0);
        expect(Number.isFinite(stats.distanceM)).toBe(true);
        const span = path.length ? path.at(-1)!.t - path[0]!.t : 0;
        expect(stats.mappedSec).toBeLessThanOrEqual(span + 1e-9);
      }),
    );
  });
});

describe("one-frame box glitches", () => {
  // 516144d: one bad box (A -> B -> A) cut a player's run into three pieces and counted two fake jumps.
  it("a run with single bad frames reads exactly as the run without them", () => {
    const glitchy = fc
      .record({
        speed: fc.double({ min: 0, max: 7, noNaN: true }),
        heading: fc.double({ min: 0, max: 2 * Math.PI, noNaN: true }),
        frames: fc.integer({ min: 30, max: 120 }),
        // Frames with a bad box: never the first or last, and never two in a row.
        bad: fc.uniqueArray(fc.integer({ min: 1, max: 58 }), { maxLength: 6 }),
        offM: fc.double({ min: 3, max: 40, noNaN: true }),
        offHeading: fc.double({ min: 0, max: 2 * Math.PI, noNaN: true }),
      })
      .map(({ speed, heading, frames, bad, offM, offHeading }) => {
        const clean = trackOver([{ speed, heading, frames, jumpM: 0, jumpHeading: 0 }]);
        const at = new Set(bad.map((b) => b * 2).filter((k) => k < frames - 1));
        const spiked = clean.map((pt, k): PathPoint =>
          at.has(k) ? { t: pt.t, p: [pt.p[0] + Math.cos(offHeading) * offM, pt.p[1] + Math.sin(offHeading) * offM] } : pt,
        );
        return { spiked, without: clean.filter((_, k) => !at.has(k)) };
      });
    fc.assert(
      fc.property(glitchy, ({ spiked, without }) => {
        const stats = playerStats(spiked);
        expect(stats.jumps).toBe(0);
        expect(stats).toEqual(playerStats(without));
      }),
    );
  });
});

describe("a steady run", () => {
  // 7a6dc57: read over half a second, box jitter showed joggers up to 1 m/s too fast.
  it("reads within the jitter of its real speed", () => {
    const jittered = fc.record({
      speed: fc.double({ min: 1, max: 7, noNaN: true }),
      heading: fc.double({ min: 0, max: 2 * Math.PI, noNaN: true }),
      // A box's bottom wanders for a few frames at a time, so the smoothing does not average it away.
      hold: fc.integer({ min: 1, max: 12 }),
      jitter: fc.array(fc.tuple(fc.constantFrom(-0.1, 0, 0.1), fc.constantFrom(-0.1, 0, 0.1)), { minLength: 45, maxLength: 120 }),
    });
    fc.assert(
      fc.property(jittered, ({ speed, heading, hold, jitter }) => {
        const clean = trackOver([{ speed, heading, frames: jitter.length, jumpM: 0, jumpHeading: 0 }]);
        const off = (k: number) => jitter[k - (k % hold)]!;
        const path = clean.map((pt, k): PathPoint => ({ t: pt.t, p: [pt.p[0] + off(k)[0], pt.p[1] + off(k)[1]] }));
        const top = playerStats(path).topSpeedMs;
        expect(top).not.toBeNull();
        // Each end of the one-second reading is off by at most the jitter, in x and in y.
        const slack = 2 * Math.SQRT2 * 0.1;
        expect(top!).toBeLessThanOrEqual(speed + slack);
        expect(top!).toBeGreaterThanOrEqual(speed - slack);
      }),
    );
  });
});

describe("a run seen from far away", () => {
  // d3e5d1e: across the field from a low drone a pixel at the feet covers metres of grass, and a few pixels of
  // box jitter read as a sprint. Top speeds are read only where the player was seen closely; distance still
  // counts everywhere.
  it("never sets a top speed from far samples, however they jitter, and reads close ones as if nothing was far", () => {
    const seen = fc.record({
      speed: fc.double({ min: 0, max: 7, noNaN: true }),
      heading: fc.double({ min: 0, max: 2 * Math.PI, noNaN: true }),
      // Per frame: how much ground a pixel covers there, and how far the box bottom jittered, metres.
      samples: fc.array(fc.tuple(fc.constantFrom(0.05, 0.25, 0.26, 1, 3), fc.double({ min: -2, max: 2, noNaN: true })), { minLength: 20, maxLength: 90 }),
    });
    fc.assert(
      fc.property(seen, ({ speed, heading, samples }) => {
        const clean = trackOver([{ speed, heading, frames: samples.length, jumpM: 0, jumpHeading: 0 }]);
        const far = clean.map((pt, k): PathPoint => {
          const [res, jitter] = samples[k]!;
          return { t: pt.t, p: [pt.p[0] + jitter * res, pt.p[1] - jitter * res], res: Math.max(res, MAX_SPEED_RES_M + 0.01) };
        });
        const close = clean.map((pt, k): PathPoint => ({ ...pt, res: Math.min(samples[k]![0], MAX_SPEED_RES_M) }));
        const fromFar = playerStats(far);
        expect(fromFar.topSpeedMs).toBeNull();
        expect(fromFar.coarseSec).toBeCloseTo(fromFar.mappedSec, 9);
        const steadyFar = clean.map((pt): PathPoint => ({ ...pt, res: 1 }));
        expect(playerStats(steadyFar).distanceM).toBe(playerStats(clean).distanceM);
        expect(playerStats(close)).toEqual(playerStats(clean));
      }),
    );
  });
});
