import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { clampRange, completeMark, draftRange, extendRange, MIN_CLIP_SECONDS } from "./clip-range";

// Invariants of a clip's range (docs/invariants.md): the clip routes and the voice drafts pass every range they
// save through `clampRange`, so what it promises is what those clips are. Throw drafts do not
// (`throws.invariants.test.ts`).

/**
 * Seconds as the player reports them (any fraction), now and then past the end. Never negative: the clip routes
 * take only times of 0 or more (`clipFields`) and the player has none before 0. (With both ends negative the
 * range would come back ending below 0.)
 */
const sec = fc.oneof(fc.integer({ min: 0, max: 8_000_000 }).map((v) => v / 1000), fc.double({ min: 0, max: 8000, noNaN: true }));
const duration = fc.option(fc.oneof(fc.integer({ min: 1, max: 8000 }), fc.double({ min: 0.5, max: 8000, noNaN: true })), { nil: undefined });

describe("clampRange", () => {
  it("starts at zero or later, never ends before it starts, and keeps inside the film to the hundredth", () => {
    fc.assert(
      fc.property(sec, sec, duration, (start, end, d) => {
        const r = clampRange({ start, end }, d);
        expect(r.start).toBeGreaterThanOrEqual(0);
        expect(r.end).toBeGreaterThanOrEqual(r.start);
        if (d) expect(r.end).toBeLessThanOrEqual(d + 0.005);
      }),
      { numRuns: 2000 },
    );
  });

  // The ends are rounded to the hundredth each on its own after the length is checked, so this could fail by
  // 0.01 s; it does only for negative times (a range from -0.006 to -0.006 comes back 2.99 s long), which no
  // route accepts. Also checked over every equal pair of ends on a 1 ms grid up to 200 s.
  it("gives at least MIN_CLIP_SECONDS whenever the film is that long, and the same range when saved again", () => {
    fc.assert(
      fc.property(sec, sec, duration, (start, end, d) => {
        const r = clampRange({ start, end }, d);
        if (!d || d >= MIN_CLIP_SECONDS) expect(r.end - r.start).toBeGreaterThanOrEqual(MIN_CLIP_SECONDS - 1e-9);
        expect(clampRange(r, d)).toEqual(r);
      }),
      { examples: [[0.005, 3.005, undefined]], numRuns: 3000 },
    );
  });

  it("gives at least MIN_CLIP_SECONDS for every moment on a 1 ms grid up to 200 s (a clip marked at one instant)", () => {
    for (let ms = 0; ms <= 200_000; ms++) {
      const r = clampRange({ start: ms / 1000, end: ms / 1000 });
      if (r.end - r.start < MIN_CLIP_SECONDS - 1e-9) expect({ at: ms / 1000, r }).toBeNull();
    }
  });

  it("puts the voice and hotkey ranges through the same rules", () => {
    fc.assert(
      fc.property(sec, sec, duration, (a, b, d) => {
        for (const r of [draftRange(a, b, d), extendRange({ start: a, end: b }, d), completeMark(a, b, d), completeMark(null, b, d)]) {
          expect(r.start).toBeGreaterThanOrEqual(0);
          expect(r.end).toBeGreaterThanOrEqual(r.start);
        }
      }),
      { numRuns: 1000 },
    );
  });
});
