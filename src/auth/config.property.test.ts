import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { safeNext } from "./config";

// Property tests for the sign-in redirect fixed in review (dbb86b4, "Harden sign-in redirects"): the page to
// return to comes from the address bar, so it must stay on this site whatever is typed there.

describe("where sign-in sends you afterwards", () => {
  const SITE = "https://film.example";
  /** Links of the kind an attacker sends: a start that browsers read as another site, then a host and a path. */
  const hostile = fc
    .tuple(
      fc.constantFrom("//", "/\\", "\\\\", "\\/", "/\t/", "/\n/", "/\r/", "/ /", "/\u0000/", "https://", "https:", "javascript:", "/%2f/", "/", "", "/sign-in", "/sign-in/../"),
      fc.array(fc.constantFrom("/", "\\", "@", ":", "?", "#", " ", "\t", "\u00a0", "\u2028", ".", "..", "evil.example", "sign-in", "players", "a"), { maxLength: 6 }),
    )
    .map(([start, rest]) => start + rest.join(""));

  // Browsers drop tabs and newlines from a URL and read a backslash as a slash, so "/\tevil.example" or
  // "/\\evil.example" leave the site unless they are refused as well as "//".
  it("is always a path on this site, and never the sign-in page", () => {
    fc.assert(
      fc.property(fc.oneof({ weight: 6, arbitrary: hostile }, { weight: 1, arbitrary: fc.string() }, { weight: 1, arbitrary: fc.string({ unit: "binary" }) }), (typed) => {
        const next = safeNext(typed);
        expect(next.startsWith("/")).toBe(true);
        expect(next.startsWith("/sign-in")).toBe(false);
        const url = new URL(next, SITE);
        expect(url.origin).toBe(SITE);
        expect(new URL(`${SITE}${next}`).origin).toBe(SITE);
      }),
      { numRuns: 300 },
    );
  });

  it("is the page asked for when that is a plain path on this site", () => {
    const segment = fc.stringMatching(/^[a-z0-9-]{1,12}$/);
    fc.assert(
      fc.property(fc.array(segment, { minLength: 1, maxLength: 4 }), fc.option(segment), (segments, query) => {
        const path = `/${segments.join("/")}${query ? `?clip=${query}` : ""}`;
        fc.pre(!path.startsWith("/sign-in"));
        expect(safeNext(path)).toBe(path);
      }),
    );
  });
});
