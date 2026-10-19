import { describe, expect, it } from "vitest";
import { findExactMentions, matchName, normalizeName } from "./roster-match";

const NAMES = [
  "Adusei", "Andy", "Asher", "Barr", "Braedon", "Chris", "Connor", "Ivan", "Jacob", "Jeff", "Josh",
  "Justin", "Kian", "Logan", "Nathan", "Noah", "Owen", "Parker", "Peter", "Riley", "Ryan", "Sureyya",
];
const roster = NAMES.map((name, i) => ({ id: `p${i}`, name }));
const byName = (n: string) => roster.find((p) => p.name === n)!;

describe("normalizeName", () => {
  it("lowercases, strips accents, punctuation and possessives", () => {
    expect(normalizeName("Josh's")).toBe("josh");
    expect(normalizeName("  Zoë. ")).toBe("zoe");
  });
});

describe("matchName", () => {
  it("resolves exact names regardless of case and punctuation", () => {
    for (const mention of ["Josh", "josh", "JOSH.", "Josh's"]) {
      expect(matchName(mention, roster)).toMatchObject({ status: "resolved", kind: "exact", player: byName("Josh") });
    }
  });

  it("resolves a name inside a longer mention", () => {
    expect(matchName("Josh number four", roster)).toMatchObject({ status: "resolved", player: byName("Josh") });
  });

  it("resolves a clearly closest misspelling as fuzzy", () => {
    expect(matchName("Adusay", roster)).toMatchObject({ status: "resolved", kind: "fuzzy", player: byName("Adusei") });
    expect(matchName("Suraya", roster)).toMatchObject({ status: "resolved", kind: "fuzzy", player: byName("Sureyya") });
    expect(matchName("Brayden", roster)).toMatchObject({ status: "resolved", kind: "fuzzy", player: byName("Braedon") });
    expect(matchName("Jakob", roster)).toMatchObject({ status: "resolved", kind: "fuzzy", player: byName("Jacob") });
  });

  it("does not guess between equally plausible players", () => {
    const close = [
      { id: "a", name: "Josh" },
      { id: "b", name: "Joss" },
    ];
    const result = matchName("Jos", close);
    expect(result.status).toBe("ambiguous");
    if (result.status === "ambiguous") expect(result.candidates.map((c) => c.id).sort()).toEqual(["a", "b"]);
  });

  it("reports duplicate roster names as ambiguous", () => {
    const dupes = [
      { id: "a", name: "Chris" },
      { id: "b", name: "Chris" },
    ];
    expect(matchName("Chris", dupes).status).toBe("ambiguous");
  });

  it("surfaces names that are not on the roster as unknown", () => {
    expect(matchName("Dave", roster)).toEqual({ status: "unknown", mention: "Dave" });
    expect(matchName("Brian", roster).status).toBe("unknown");
    expect(matchName("", roster).status).toBe("unknown");
  });

  it("does not stretch short names into other short names", () => {
    expect(matchName("Jon", roster).status).toBe("unknown");
    expect(matchName("Andrew", roster).status).toBe("unknown");
  });
});

describe("findExactMentions", () => {
  it("finds roster names spoken verbatim", () => {
    const found = findExactMentions("Great cut from Ryan, but Owen's throw was late.", roster);
    expect(found.map((p) => p.name)).toEqual(["Owen", "Ryan"]);
  });

  it("does not fuzzy match ordinary words", () => {
    expect(findExactMentions("Set the bar, own the lane, and run it back", roster)).toEqual([]);
  });
});
