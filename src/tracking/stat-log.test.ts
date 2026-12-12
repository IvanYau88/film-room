import { describe, expect, it } from "vitest";
import {
  filmPoints,
  lineRejections,
  logNames,
  offLineNames,
  parseCsv,
  parseUltiAnalytics,
  proposeNames,
  proposePointShots,
  statCheck,
  type SavedLog,
} from "./stat-log";

const HEADER =
  "Date/Time,Tournamemnt,Opponent,Point Elapsed Seconds,Line,Our Score - End of Point,Their Score - End of Point,Event Type,Action,Passer,Receiver,Defender,Hang Time (secs),Player 0,Player 1,Player 2,Player 3,Player 4,Player 5,Player 6,Player 7,Elapsed Time (secs)";
const LINE_A = "Ana,Bo,Cy,Di,Ed,Flo,Gus,,";
const LINE_B = "Hal,Ivy,Jo,Kit,Lu,Mo,Ned,,";
const CSV = [
  HEADER,
  // Point 1: we pull, they score.
  `2026-10-10 10:59,101,Rivals,80,D,0,1,Defense,Pull,,,Ana,6.2,${LINE_A}0`,
  `2026-10-10 10:59,101,Rivals,80,D,0,1,Defense,Throwaway,,,Anonymous,,${LINE_A}20`,
  `2026-10-10 10:59,101,Rivals,80,D,0,1,Offense,Catch,Bo,Cy,,,${LINE_A}30`,
  `2026-10-10 10:59,101,Rivals,80,D,0,1,Offense,Throwaway,Cy,Anonymous,,,${LINE_A}40`,
  `2026-10-10 10:59,101,Rivals,80,D,0,1,Defense,Goal,,,Anonymous,,${LINE_A}78`,
  // Point 2: we receive and score.
  `2026-10-10 10:59,101,Rivals,60,O,1,1,Offense,Catch,Hal,Ivy,,,${LINE_B}180`,
  `2026-10-10 10:59,101,Rivals,60,O,1,1,Offense,Catch,Ivy,Jo,,,${LINE_B}190`,
  `2026-10-10 10:59,101,Rivals,60,O,1,1,Offense,Goal,Jo,Kit,,,${LINE_B}200`,
  // Another game.
  `2026-10-11 09:00,101,Others,50,O,1,0,Offense,Goal,Hal,"Ivy",,,${LINE_B}30`,
].join("\r\n");

describe("parseCsv", () => {
  it("reads quoted fields with commas and quotes", () => {
    expect(parseCsv('a,"b,c","say ""hi"""\n1,2,3\n')).toEqual([
      ["a", "b,c", 'say "hi"'],
      ["1", "2", "3"],
    ]);
  });
});

describe("parseUltiAnalytics", () => {
  const games = parseUltiAnalytics(CSV);
  it("splits games and points, with the line and events", () => {
    expect(games.map((g) => g.opponent)).toEqual(["Rivals", "Others"]);
    const [p1, p2] = games[0]!.points;
    expect(games[0]!.points).toHaveLength(2);
    expect(p1!).toMatchObject({ ours: 0, theirs: 1, start: "D", seconds: 80, line: ["Ana", "Bo", "Cy", "Di", "Ed", "Flo", "Gus"] });
    expect(p1!.events).toHaveLength(5);
    expect(p1!.events[1]!.defender).toBeNull();
    expect(p2!.events.map((e) => [e.action, e.passer, e.receiver, e.t])).toEqual([
      ["Catch", "Hal", "Ivy", 180],
      ["Catch", "Ivy", "Jo", 190],
      ["Goal", "Jo", "Kit", 200],
    ]);
  });
  it("refuses a file that is not an export", () => {
    expect(() => parseUltiAnalytics("name,goals\nAna,3\n")).toThrow(/UltiAnalytics/);
  });
  it("lists every name, Anonymous left out", () => {
    expect(logNames(games[0]!)).toContain("Ana");
    expect(logNames(games[0]!)).not.toContain("Anonymous");
  });
});

describe("proposeNames", () => {
  const roster = [
    { id: "a", name: "Ana Lee" },
    { id: "b", name: "Bo" },
    { id: "c1", name: "Cy One" },
    { id: "c2", name: "Cy Two" },
    { id: "d", name: "Dianne" },
  ];
  it("matches whole names and unique first names, never a shared first name", () => {
    expect(proposeNames(["Ana", "Bo", "Cy", "Zed"], roster)).toEqual({ Ana: "a", Bo: "b", Cy: null, Zed: null });
  });
});

const game = parseUltiAnalytics(CSV)[0]!;
const roster = Object.fromEntries("Ana Bo Cy Di Ed Flo Gus Hal Ivy Jo Kit Lu Mo Ned".split(" ").map((n) => [n, n.toLowerCase()]));

describe("proposePointShots", () => {
  const shot = (startSec: number, endSec: number, named: string[]) => ({ startSec, endSec, named });
  it("gives each point the shot whose names are its line, in order, past shots too few are named in", () => {
    const shots = [
      shot(0, 100, ["ana", "bo", "cy", "di", "ed", "flo", "gus", "hal"]),
      shot(100, 108, ["hal"]),
      shot(108, 190, ["hal", "ivy", "jo", "kit", "lu", "mo"]),
    ];
    expect(proposePointShots(game.points, shots, roster)).toEqual([
      { startSec: 0, endSec: 100 },
      { startSec: 108, endSec: 190 },
    ]);
  });
  it("leaves a point off where no shot's names are like its line", () => {
    expect(proposePointShots(game.points, [shot(0, 600, ["ana", "hal", "ivy", "bo"])], roster)).toEqual([null, null]);
  });
});

const saved: SavedLog = { game, team: "", names: roster, spans: [{ startSec: 100, endSec: 200 }, { startSec: 300, endSec: 400 }] };

describe("lines", () => {
  it("rules out everyone not on the line for tracks starting in a point, keeping the coach's answers", () => {
    const ours = Object.values(roster);
    const coach = new Map([["ana", new Set([99])]]);
    const out = lineRejections(filmPoints(saved), [{ trackId: 1, firstT: 140 }, { trackId: 2, firstT: 290 }, { trackId: 3, firstT: 340 }], -40, ours, coach);
    expect(out.get("ana")).toEqual(new Set([99, 3]));
    expect(out.get("hal")).toEqual(new Set([1]));
    // Track 2 starts between points (250 on the film): nobody ruled out.
    expect([...out.values()].some((s) => s.has(2))).toBe(false);
  });
  it("rules nobody out where the line is not all on the roster", () => {
    const partial = { ...saved, names: { ...roster, Gus: null } };
    const out = lineRejections(filmPoints(partial), [{ trackId: 1, firstT: 150 }], 0, Object.values(roster), new Map());
    expect(out.size).toBe(0);
  });
  it("flags a name in a point its player sat out", () => {
    const labels = [
      { trackId: 1, playerId: "hal", startT: 110, endT: 150 },
      { trackId: 2, playerId: "ana", startT: 110, endT: 150 },
    ];
    expect(offLineNames(saved, labels, 0, new Set(Object.values(roster)))).toEqual([{ trackId: 1, playerId: "hal", startSec: 110, endSec: 150, point: 1, score: "0-1" }]);
  });
});

describe("statCheck", () => {
  it("lists players whose throws or catches differ between the log and the film", () => {
    const t = (endSec: number, from: string | null, to: string | null, incomplete = false) => ({ endSec, thrower: { playerId: from }, receiver: { playerId: to }, incomplete });
    const rows = statCheck(saved, [t(320, "hal", "ivy"), t(330, "ivy", "jo"), t(340, "jo", "kit"), t(150, "bo", "cy"), t(500, "cy", "di")]);
    // Cy threw one more on the log (the throwaway, which the film never saw).
    expect(rows).toEqual([{ playerId: "cy", log: { throws: 1, catches: 1 }, film: { throws: 0, catches: 1 } }]);
  });
});
