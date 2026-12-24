import { describe, expect, it } from "vitest";
import { findExactMentions, matchName, normalizeName } from "./roster-match";

const NAMES = [
  "Adeola", "Amir", "Aspen", "Bart", "Brody", "Clive", "Cormac", "Ilan", "Jalen", "Jens", "Joel",
  "Jules", "Kofi", "Luca", "Nico", "Nolan", "Otis", "Paxton", "Pierce", "Remy", "Rory", "Selene",
];
const roster = NAMES.map((name, i) => ({ id: `p${i}`, name }));
const byName = (n: string) => roster.find((p) => p.name === n)!;

describe("normalizeName", () => {
  it("lowercases, strips accents, punctuation and possessives", () => {
    expect(normalizeName("Joel's")).toBe("joel");
    expect(normalizeName("  Zoë. ")).toBe("zoe");
  });
});

describe("matchName", () => {
  it("resolves exact names regardless of case and punctuation", () => {
    for (const mention of ["Joel", "joel", "JOEL.", "Joel's"]) {
      expect(matchName(mention, roster)).toMatchObject({ status: "resolved", kind: "exact", player: byName("Joel") });
    }
  });

  it("resolves a name inside a longer mention", () => {
    expect(matchName("Joel number four", roster)).toMatchObject({ status: "resolved", player: byName("Joel") });
  });

  it("takes a whole name over a shorter one inside it", () => {
    const pair = [{ id: "m", name: "Mary" }, { id: "mk", name: "Mary Kate" }];
    expect(matchName("Mary Kate", pair)).toMatchObject({ status: "resolved", kind: "exact", player: { id: "mk" } });
    expect(matchName("Mary", pair)).toMatchObject({ status: "resolved", kind: "exact", player: { id: "m" } });
  });

  it("resolves a clearly closest misspelling as fuzzy", () => {
    expect(matchName("Adeolu", roster)).toMatchObject({ status: "resolved", kind: "fuzzy", player: byName("Adeola") });
    expect(matchName("Selin", roster)).toMatchObject({ status: "resolved", kind: "fuzzy", player: byName("Selene") });
    expect(matchName("Brodie", roster)).toMatchObject({ status: "resolved", kind: "fuzzy", player: byName("Brody") });
    expect(matchName("Jalin", roster)).toMatchObject({ status: "resolved", kind: "fuzzy", player: byName("Jalen") });
  });

  it("does not guess between equally plausible players", () => {
    const close = [
      { id: "a", name: "Joel" },
      { id: "b", name: "Joey" },
    ];
    const result = matchName("Joe", close);
    expect(result.status).toBe("ambiguous");
    if (result.status === "ambiguous") expect(result.candidates.map((c) => c.id).sort()).toEqual(["a", "b"]);
  });

  it("reports duplicate roster names as ambiguous", () => {
    const dupes = [
      { id: "a", name: "Clive" },
      { id: "b", name: "Clive" },
    ];
    expect(matchName("Clive", dupes).status).toBe("ambiguous");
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
    const found = findExactMentions("Great cut from Rory, but Otis's throw was late.", roster);
    expect(found.map((p) => p.name)).toEqual(["Otis", "Rory"]);
  });

  it("finds a name of two words, and not the shorter name inside it", () => {
    const pair = [{ id: "m", name: "Mary" }, { id: "mk", name: "Mary Kate" }, { id: "js", name: "Joel Smith" }];
    const ids = (text: string) => findExactMentions(text, pair).map((p) => p.id);
    expect(ids("Mary Kate's cut was great")).toEqual(["mk"]);
    expect(ids("Mary threw it to Mary Kate, then Joel Smith scored")).toEqual(["m", "mk", "js"]);
    expect(ids("Joel was open")).toEqual([]);
  });

  it("does not make a name out of neighbouring words", () => {
    const names = ["Asa", "Isa", "Joel", "Joel Smith"].map((name) => ({ id: name, name }));
    const ids = (text: string) => findExactMentions(text, names).map((p) => p.id);
    expect(ids("Joel is a step late on the swing")).toEqual(["Joel"]);
    expect(ids("Joel should clear as a handler there")).toEqual(["Joel"]);
    expect(ids("Isa threw it to Asa")).toEqual(["Asa", "Isa"]);
  });

  it("does not join two players across punctuation", () => {
    const names = ["Mary", "Kate", "Mary Kate"].map((name) => ({ id: name, name }));
    const ids = (text: string) => findExactMentions(text, names).map((p) => p.id);
    for (const text of [
      "Great throw from Mary. Kate was late on the swing",
      "Mary, Kate and the handler were too close",
      'She yelled "Mary!" Kate was late',
      "Mary & Kate were too close",
      "Mary - Kate was late",
    ]) {
      expect(ids(text), text).toEqual(["Mary", "Kate"]);
    }
    expect(ids("Great throw from Mary Kate. Mary was late")).toEqual(["Mary", "Mary Kate"]);
  });

  it("finds a hyphenated name with or without its hyphen", () => {
    const names = ["Chase", "Mary-Kate", "Ann-Marie Lee", "Jo Beth"].map((name) => ({ id: name, name }));
    const ids = (text: string) => findExactMentions(text, names).map((p) => p.id);
    expect(ids("Mary-Kate was open")).toEqual(["Mary-Kate"]);
    expect(ids("Mary Kate was open")).toEqual(["Mary-Kate"]);
    expect(ids("Ann-Marie Lee was open")).toEqual(["Ann-Marie Lee"]);
    expect(ids("Ann Marie Lee was open")).toEqual(["Ann-Marie Lee"]);
    expect(ids("Jo-Beth was open")).toEqual(["Jo Beth"]);
    expect(ids("a chase-down block")).toEqual([]);
  });

  it("does not fuzzy match ordinary words", () => {
    expect(findExactMentions("Set the bar, own the lane, and run it back", roster)).toEqual([]);
  });
});
