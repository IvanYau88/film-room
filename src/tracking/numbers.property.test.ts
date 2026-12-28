import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { DEFAULT_NUMBER_RULES, rosterNumber } from "./numbers";

// Property test for a bug fixed in reading jersey numbers: the rule the fix set, for any reads.

const jerseyNumber = fc.oneof(fc.integer({ min: 0, max: 9 }).map(String), fc.integer({ min: 0, max: 99 }).map((n) => String(n).padStart(2, "0")), fc.integer({ min: 10, max: 99 }).map(String));
/** What the reader saw on one track: each number and how many times. */
const reads = fc.dictionary(jerseyNumber, fc.integer({ min: 1, max: 12 }), { maxKeys: 5 });
const roster = fc.uniqueArray(jerseyNumber, { minLength: 1, maxLength: 12 }).map((n) => new Set(n));

describe("the number a track says", () => {
  // fc9d196: half of a two-digit number reads as one digit, which made a third of the reads on the BBQ film
  // wrong. A lone digit that is part of a teammate's two-digit number never names anyone.
  it("is a number on the roster, never a lone digit a teammate's number contains", () => {
    fc.assert(
      fc.property(reads, roster, (jersey, numbers) => {
        const said = rosterNumber({ jersey }, numbers);
        if (!said) return;
        expect(numbers.has(said.number)).toBe(true);
        if (said.number.length === 1) expect([...numbers].some((n) => n !== said.number && n.includes(said.number))).toBe(false);
        expect(said.votes).toBe(jersey[said.number]);
        expect(said.margin).toBeGreaterThanOrEqual(DEFAULT_NUMBER_RULES.minMargin);
      }),
    );
  });
});
