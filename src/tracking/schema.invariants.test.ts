import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { shotIndexAt, shotStarts } from "./shots";
import { toFileTime, toYoutubeTime } from "./schema";

// Invariants of the two clocks (docs/invariants.md): file time (the tracker's) and YouTube time (the player's),
// apart by the run's sync offset. The page works in YouTube time and the routes turn it back into file time.

/** Times and offsets as stored: milliseconds, an offset either way of up to two minutes. */
const fileT = fc.integer({ min: 0, max: 7_200_000 }).map((v) => v / 1000);
const offset = fc.integer({ min: -120_000, max: 120_000 }).map((v) => v / 1000);

const shotOf = (cuts: readonly number[], t: number) => cuts.filter((c) => c <= t).length;

describe("toFileTime and toYoutubeTime", () => {
  it("come back to within rounding of where they started", () => {
    fc.assert(
      fc.property(fileT, offset, (t, o) => {
        const back = toFileTime(toYoutubeTime(t, o), o);
        expect(Math.abs(back - t)).toBeLessThanOrEqual(4 * Number.EPSILON * Math.max(1, Math.abs(t), Math.abs(o)));
      }),
      { numRuns: 2000 },
    );
  });

  // COUNTEREXAMPLE. The trip is not exact in floating point, and the routes compare file times with cuts exactly.
  // Minimal: a cut at 1 s with the film 3.1 s into the YouTube video comes back at 0.9999999999999996 s, before
  // the cut (fast-check's own shrink: a cut at 0.02 s, offset -64.021 s, back at 0.01999999999999602 s). The page
  // shows a drone flight starting at cut + offset (`shotStarts`) and allows for this itself (`shotIndexAt` adds
  // 1e-6); the server does not. A drag on the first frame of a flight makes the hide-area route
  // (`cuts.filter((c) => c <= at)`) read the flight before and hide a player there: `hidden.invariants.test.ts`
  // shows it through the routes. Over cuts and offsets on a millisecond grid about 1 in 60 pairs comes back early.
  it.fails("keep a moment on a cut in the shot it starts", () => {
    fc.assert(
      fc.property(fc.uniqueArray(fileT.filter((t) => t > 0), { minLength: 1, maxLength: 5 }), offset, fc.nat(), (raw, o, pick) => {
        const cuts = [...raw].sort((a, b) => a - b);
        const c = cuts[pick % cuts.length]!;
        // The page agrees with itself...
        const starts = shotStarts(cuts, [0, Infinity], o);
        expect(shotIndexAt(starts, toYoutubeTime(c, o))).toBe(shotOf(cuts, c));
        // ...and the server should agree with the page.
        expect(shotOf(cuts, toFileTime(toYoutubeTime(c, o), o))).toBe(shotOf(cuts, c));
      }),
      { examples: [[[1], 3.1, 0]], numRuns: 500 },
    );
  });
});
