import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { clampRange, completeMark, draftRange, extendRange, MIN_CLIP_SECONDS } from "./clip-range";

// Invariants of a clip's range (docs/invariants.md): the clip routes and the voice drafts pass every range they
// save through `clampRange`, as throw drafts do, so what it promises is what those clips are.

/** Seconds as the player reports them (any fraction), now and then past the end or, as a lead gives, before 0. */
const sec = fc.oneof(fc.integer({ min: -10_000, max: 8_000_000 }).map((v) => v / 1000), fc.double({ min: -10, max: 8000, noNaN: true }));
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

  // The hard case is a range close to the minimum whose ends sit half way between two hundredths: rounded each on
  // its own after the length was checked, 1.515 to 4.515 s came back as 1.52 to 4.51, 2.99 s long. Up to 8000 s only
  // that start and 1.765 s broke, so the starts stay close to 0: spread over a whole film, a run hardly ever meets either.
  const nearMinimum = fc
    .tuple(fc.integer({ min: 0, max: 200 }), fc.integer({ min: -1, max: 1 }))
    .map(([k, ms]): [number, number] => [(2 * k + 1) / 200, ((2 * k + 1) * 5 + 3000 + ms) / 1000]);
  const anyRange = fc.oneof(fc.tuple(sec, sec), nearMinimum);

  it("gives at least MIN_CLIP_SECONDS whenever the film is that long, and the same range when saved again", () => {
    fc.assert(
      fc.property(anyRange, duration, ([start, end], d) => {
        const r = clampRange({ start, end }, d);
        if (!d || d >= MIN_CLIP_SECONDS) expect(r.end - r.start).toBeGreaterThanOrEqual(MIN_CLIP_SECONDS - 1e-9);
        expect(clampRange(r, d)).toEqual(r);
      }),
      { examples: [[[1.515, 4.515], undefined], [[-0.006, -0.006], undefined]], numRuns: 3000 },
    );
  });

  it("gives at least MIN_CLIP_SECONDS on a 1 ms grid up to 8000 s, for a clip marked at one instant or exactly that long", () => {
    for (let ms = 0; ms <= 8_000_000; ms++) {
      for (const end of [ms / 1000, (ms + MIN_CLIP_SECONDS * 1000) / 1000]) {
        const r = clampRange({ start: ms / 1000, end });
        if (r.end - r.start < MIN_CLIP_SECONDS - 1e-9) expect({ at: ms / 1000, end, r }).toBeNull();
      }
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
