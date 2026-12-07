import { describe, expect, it } from "vitest";
import { nameMatches, orderTeam } from "./team-order";
import type { ClipMix } from "./types";

const mix = (total: number, lastFilmedOn: string | null): ClipMix => ({ total, positive: total, negative: 0, coaching: 0, lastFilmedOn });
const players = [
  { id: "a", name: "Zed" },
  { id: "b", name: "Amy" },
  { id: "c", name: "Kai" },
  { id: "d", name: "Bo" },
];
const counts = { a: mix(5, "2026-11-09"), b: mix(1, "2026-10-01"), c: mix(5, "2026-11-20") };

describe("orderTeam", () => {
  it("orders by name", () => {
    expect(orderTeam(players, counts, "name").map((p) => p.name)).toEqual(["Amy", "Bo", "Kai", "Zed"]);
  });

  it("orders by most clips, ties by name", () => {
    expect(orderTeam(players, counts, "most").map((p) => p.name)).toEqual(["Kai", "Zed", "Amy", "Bo"]);
  });

  it("puts players with no clips, then the longest since a clip, first", () => {
    expect(orderTeam(players, counts, "oldest").map((p) => p.name)).toEqual(["Bo", "Amy", "Zed", "Kai"]);
  });
});

describe("nameMatches", () => {
  it("finds every word, ignoring case and accents", () => {
    expect(nameMatches("Zoë Adusei", "")).toBe(true);
    expect(nameMatches("Zoë Adusei", "zoe")).toBe(true);
    expect(nameMatches("Zoë Adusei", "adu ZO")).toBe(true);
    expect(nameMatches("Zoë Adusei", "sam")).toBe(false);
  });
});
