import { describe, expect, it } from "vitest";
import type { TrackEnds } from "./labels";
import { findNumbers, numberMatches, numberSummary, parseRosterLine, rosterNumber, saysOtherNumber, trackNumber, withJersey } from "./numbers";

const t = (trackId: number, firstT: number, lastT: number, jersey?: Record<string, number>): TrackEnds => ({
  trackId,
  firstT,
  lastT,
  firstBox: [0, 0, 0.1, 0.1],
  lastBox: [0, 0, 0.1, 0.1],
  team: null,
  ...(jersey ? { jersey } : {}),
});

describe("trackNumber", () => {
  it("takes the number that leads the next by two reads", () => {
    expect(trackNumber(t(1, 0, 1, { "31": 3, "34": 1 }))).toEqual({ number: "31", votes: 3, margin: 2 });
    expect(trackNumber(t(1, 0, 1, { "31": 3, "34": 2 }))).toBeNull();
    expect(trackNumber(t(1, 0, 1, { "16": 2 }))).toEqual({ number: "16", votes: 2, margin: 2 });
    expect(trackNumber(t(1, 0, 1))).toBeNull();
  });

  it("wants three for a lone digit, the reader's commonest mistake", () => {
    expect(trackNumber(t(1, 0, 1, { "4": 2 }))).toBeNull();
    expect(trackNumber(t(1, 0, 1, { "4": 4, "14": 1 }))).toEqual({ number: "4", votes: 4, margin: 3 });
    expect(trackNumber(t(1, 0, 1, { "00": 2 }))?.number).toBe("00");
  });
});

describe("numberMatches", () => {
  it("does not trust two tracks showing the number at the same time, named or not", () => {
    const tracks = [t(1, 0, 10, { "31": 5 }), t(2, 20, 30, { "31": 2 }), t(3, 25, 40, { "31": 3 }), t(4, 50, 60, { "34": 9 })];
    expect(numberMatches("31", tracks).map((m) => [m.trackId, m.ambiguous])).toEqual([
      [1, false],
      [2, true],
      [3, true],
    ]);
    // Track 3 named: track 2 is still on screen with it, so still in doubt.
    expect(numberMatches("31", tracks, new Set([3])).map((m) => [m.trackId, m.ambiguous])).toEqual([
      [1, false],
      [2, true],
    ]);
  });

  it("lets tracks touch for a moment at a hand-over", () => {
    const tracks = [t(1, 0, 10.5, { "31": 5 }), t(2, 10, 20, { "31": 5 })];
    expect(numberMatches("31", tracks).every((m) => !m.ambiguous)).toBe(true);
  });
});

describe("numberSummary", () => {
  it("counts each numbered player's sure tracks and screen time, most first", () => {
    const tracks = [
      t(1, 0, 10, { "31": 5 }),
      t(2, 20, 50, { "34": 5 }),
      t(3, 60, 70, { "34": 4 }),
      t(4, 80, 90, { "34": 4 }),
      t(5, 85, 95, { "34": 4 }),
    ];
    const players = [
      { id: "tommy", number: "31" },
      { id: "ryan", number: "34" },
      { id: "nick", number: "14" },
      { id: "nobody" },
    ];
    expect(numberSummary(players, tracks, new Set(), new Map([["ryan", new Set([3])]]))).toEqual([
      { playerId: "ryan", number: "34", tracks: 1, seconds: 30, ambiguous: 2 },
      { playerId: "tommy", number: "31", tracks: 1, seconds: 10, ambiguous: 0 },
    ]);
    expect(numberSummary(players, tracks, new Set([1]))).not.toContainEqual(expect.objectContaining({ playerId: "tommy" }));
  });
});

describe("saysOtherNumber and findNumbers", () => {
  it("only counts numbers worn on the player's own team", () => {
    const players = [
      { id: "tommy", number: "31" },
      { id: "ryan", number: "34" },
      { id: "theirs", team: "Dreadnought", number: "77" },
      { id: "sam" },
    ];
    const tommy = findNumbers(players, "tommy")!;
    expect([...tommy.roster].sort()).toEqual(["31", "34"]);
    expect(saysOtherNumber(t(1, 0, 1, { "34": 3 }), tommy.own, tommy.roster)).toBe(true);
    expect(saysOtherNumber(t(1, 0, 1, { "77": 3 }), tommy.own, tommy.roster)).toBe(false);
    expect(saysOtherNumber(t(1, 0, 1, { "31": 3 }), tommy.own, tommy.roster)).toBe(false);
    expect(findNumbers(players, "sam")).toEqual({ own: null, roster: tommy.roster });
    expect(findNumbers([{ id: "a" }, { id: "b" }], "a")).toBeNull();
  });
});

describe("withJersey and parseRosterLine", () => {
  it("puts reads added after import in place of the track's own", () => {
    const tracks = [t(1, 0, 1, { "31": 2 }), t(2, 0, 1)];
    expect(withJersey(tracks, { "2": { "16": 3 }, "1": { "34": 2 } }).map((x) => x.jersey)).toEqual([{ "34": 2 }, { "16": 3 }]);
    expect(withJersey(tracks, {})).toBe(tracks);
  });

  it("splits a pasted roster line into name and number", () => {
    expect(parseRosterLine("Ryan N #34")).toEqual({ name: "Ryan N", number: "34" });
    expect(parseRosterLine("  Jared #00 ")).toEqual({ name: "Jared", number: "00" });
    expect(parseRosterLine("Zach W")).toEqual({ name: "Zach W" });
    expect(parseRosterLine("#4")).toEqual({ name: "#4" });
  });
});

describe("rosterNumber", () => {
  const roster = new Set(["24", "4", "5", "00"]);
  it("does not trust a lone digit that is part of a teammate's number", () => {
    // "4" leads, but 24 is on the roster: half of 24 reads as 4.
    expect(rosterNumber(t(1, 0, 1, { "4": 9, "24": 1 }), roster)).toBeNull();
    expect(rosterNumber(t(2, 0, 1, { "4": 2, "24": 5 }), roster)?.number).toBe("24");
  });
  it("trusts a lone digit nobody else's number contains, at the two-digit margin", () => {
    expect(rosterNumber(t(3, 0, 1, { "5": 2 }), roster)?.number).toBe("5");
  });
  it("reads only numbers on the roster", () => {
    expect(rosterNumber(t(4, 0, 1, { "77": 9, "00": 3 }), roster)?.number).toBe("00");
  });
});
