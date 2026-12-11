import { describe, expect, it } from "vitest";
import { filterClips, NO_FILTER } from "./clip-filter";

const clips = [
  { id: "1", tag: "positive" as const, playerIds: ["a"] },
  { id: "2", tag: "coaching" as const, playerIds: ["a", "b"] },
  { id: "3", tag: "coaching" as const, playerIds: [] },
];

describe("filterClips", () => {
  it("narrows by kind, by player, or both", () => {
    expect(filterClips(clips, NO_FILTER)).toHaveLength(3);
    expect(
      filterClips(clips, { tag: "coaching", playerId: null }).map((c) => c.id),
    ).toEqual(["2", "3"]);
    expect(
      filterClips(clips, { tag: null, playerId: "a" }).map((c) => c.id),
    ).toEqual(["1", "2"]);
    expect(
      filterClips(clips, { tag: "coaching", playerId: "b" }).map((c) => c.id),
    ).toEqual(["2"]);
  });
});
