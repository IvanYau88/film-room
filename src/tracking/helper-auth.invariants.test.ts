import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { bearerToken, helperKeyHash, helperTokenMatches, newHelperKey, HELPER_KEY_PREFIX } from "./helper-auth";

// Invariants of the helper's token (docs/invariants.md): the site's token opens the helper routes, and nothing
// else does, however the header is written.

/** Tokens as configured: visible ASCII, no spaces (an environment variable or a generated key). */
const token = fc.string({ unit: fc.integer({ min: 0x21, max: 0x7e }).map((c) => String.fromCharCode(c)), minLength: 1, maxLength: 80 });
/** The configured token and the one sent: the right one half the time, else a near miss or another token. */
const tokenAndGiven = token.chain((expected) =>
  fc.tuple(
    fc.constant(expected),
    fc.oneof(
      { weight: 3, arbitrary: fc.constant(expected) },
      { weight: 1, arbitrary: fc.constantFrom(expected + "x", expected.slice(0, -1) || "x", expected.toUpperCase(), expected.toLowerCase()) },
      { weight: 2, arbitrary: token },
    ),
  ),
);
const scheme = fc.constantFrom("Bearer", "bearer", "BEARER", "BeArEr");
const spaces = fc.integer({ min: 1, max: 3 }).map((n) => " ".repeat(n));

describe("helperTokenMatches", () => {
  it("lets in exactly the configured token, however the header is spaced or cased", () => {
    fc.assert(
      fc.property(tokenAndGiven, scheme, spaces, fc.boolean(), ([expected, given], word, gap, pad) => {
        const header = `${pad ? "  " : ""}${word}${gap}${given}${pad ? " " : ""}`;
        expect(bearerToken(header)).toBe(given);
        expect(helperTokenMatches(expected, header)).toBe(given === expected);
        expect(helperTokenMatches(expected, header.replace(word, "Basic"))).toBe(false);
      }),
      { numRuns: 1000 },
    );
  });

  it("never lets in a missing token or a header with something after it", () => {
    fc.assert(
      fc.property(token, token, (expected, extra) => {
        expect(helperTokenMatches(expected, null)).toBe(false);
        expect(helperTokenMatches(expected, "Bearer")).toBe(false);
        expect(helperTokenMatches(expected, `Bearer ${expected} ${extra}`)).toBe(false);
        expect(helperTokenMatches(expected, expected)).toBe(false);
      }),
      { numRuns: 300 },
    );
  });
});

describe("helper keys", () => {
  it("are told apart from each other and from the site's token by their stored hash", () => {
    const keys = Array.from({ length: 200 }, () => newHelperKey());
    expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(keys.map(helperKeyHash)).size).toBe(keys.length);
    for (const k of keys) {
      expect(k.startsWith(HELPER_KEY_PREFIX)).toBe(true);
      expect(bearerToken(`Bearer ${k}`)).toBe(k);
      expect(helperKeyHash(k)).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});
