import { describe, expect, it } from "vitest";
import { filmTeams, isOurs, otherTeams, rosterFor, ourTeamOnly } from "./teams";

const players = [
  { id: "1", name: "Connor" },
  { id: "2", name: "Connor", team: "Colorado" },
  { id: "3", name: "Tom", team: "Carleton" },
  { id: "4", name: "Asher", team: "" },
];

describe("teams", () => {
  it("offers only our team on a film with no teams set", () => {
    expect(filmTeams({})).toEqual([""]);
    expect(rosterFor(players, {}).map((p) => p.id)).toEqual(["1", "4"]);
    expect(rosterFor(players, { teams: [] }).map((p) => p.id)).toEqual(["1", "4"]);
  });

  it("offers exactly the teams playing in the film", () => {
    expect(rosterFor(players, { teams: ["Colorado"] }).map((p) => p.id)).toEqual(["2"]);
    expect(rosterFor(players, { teams: ["", "Carleton"] }).map((p) => p.id)).toEqual(["1", "3", "4"]);
  });

  it("tells our players from other teams and lists the other teams", () => {
    expect(players.map(isOurs)).toEqual([true, false, false, true]);
    expect(otherTeams(players)).toEqual(["Carleton", "Colorado"]);
  });

  it("counts only our team in a game, and everyone in a practice or scouting film", () => {
    expect(ourTeamOnly({ teams: ["", "Carleton"] })).toBe(true);
    expect(ourTeamOnly({})).toBe(false);
    expect(ourTeamOnly({ teams: [""] })).toBe(false);
    expect(ourTeamOnly({ teams: ["Colorado", "Carleton"] })).toBe(false);
  });
});
