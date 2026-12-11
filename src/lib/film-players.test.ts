import { describe, expect, it } from "vitest";
import { filmPlayers } from "./film-players";

const roster = [
  { id: "a", name: "Aspen" },
  { id: "b", name: "Blake" },
  { id: "c", name: "Casey" },
  { id: "x", name: "Xan", team: "Other" },
];

describe("filmPlayers", () => {
  it("counts saved clips per player and lists our players with none", () => {
    const r = filmPlayers(
      [
        { status: "accepted", playerIds: ["b"] },
        { status: "accepted", playerIds: ["a", "b"] },
        { status: "pending", playerIds: ["c"] },
      ],
      roster,
    );
    expect(r.withClips.map((w) => [w.player.name, w.count])).toEqual([
      ["Blake", 2],
      ["Aspen", 1],
    ]);
    // Drafts do not count, and the other team is never "missing".
    expect(r.without.map((p) => p.name)).toEqual(["Casey"]);
  });
});
