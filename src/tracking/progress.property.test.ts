import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { busiestMoment, type Gap } from "./progress";

// Property test for a bug fixed in where Next to name pauses: the rule the fix set, for any shot.

describe("Next to name", () => {
  const stretch = fc.tuple(fc.integer({ min: 0, max: 200 }), fc.integer({ min: 1, max: 80 })).map(([from, len]): Gap => [from / 2, (from + len) / 2]);
  const within = fc.tuple(fc.integer({ min: 0, max: 200 }), fc.integer({ min: 1, max: 200 })).map(([from, len]) => [from / 2, (from + len) / 2] as const);

  // 566ec75: it paused 3 s into the shot, where everyone is often named already. It pauses where the most
  // people are still unnamed, at the earliest such moment, and says how many.
  it("pauses inside the shot at the earliest moment with the most unnamed people on screen", () => {
    fc.assert(
      fc.property(fc.array(stretch, { maxLength: 12, size: "max" }), within, (gaps, [start, end]) => {
        const unnamedAt = (t: number) => gaps.filter(([a, b]) => a < t && t < b).length;
        // Between two neighbouring starts and ends the count cannot change: one moment in each says it all.
        const edges = [...new Set([start, end, ...gaps.flatMap(([a, b]) => [a, b]).filter((t) => t > start && t < end)])].sort((a, b) => a - b);
        const moments = edges.slice(0, -1).map((t, k) => (t + edges[k + 1]!) / 2);
        const most = Math.max(0, ...moments.map(unnamedAt));
        const best = busiestMoment(gaps, start, end);
        if (most === 0) {
          expect(best).toBeNull();
          return;
        }
        expect(best!.unnamed).toBe(most);
        expect(best!.t).toBeGreaterThan(start);
        expect(best!.t).toBeLessThan(end);
        expect(unnamedAt(best!.t)).toBe(most);
        for (const t of moments) if (t < best!.t) expect(unnamedAt(t)).toBeLessThan(most);
      }),
    );
  });
});
