import { describe, expect, it } from "vitest";
import type { Throw, ThrowEnd } from "./throws";
import {
  lengthsOver,
  lineGrid,
  matchupsOver,
  partsOf,
  played,
  shotResult,
  shotsOf,
  teamsByShot,
  throwStats,
  workload,
  type NamedMetrics,
  type Shot,
} from "./workload";

const metrics = (playerId: string | null, distanceM: number, topSpeedMs: number | null, fastRuns: number, mappedSec: number): NamedMetrics => ({
  trackId: 1,
  team: null,
  distanceM,
  topSpeedMs,
  mappedSec,
  coarseSec: 0,
  jumps: 0,
  fastRuns,
  playerId,
});

describe("shots", () => {
  it("are the stretches between cuts on the YouTube clock, without the short ones", () => {
    // Cuts at 36.9 and 51.7 s, a 5 s re-frame at 36.9 to 41.9, tracked from 0 to 120 s, YouTube 100 s ahead.
    expect(shotsOf([51.7, 36.9, 41.9], [0, 120], 100)).toEqual([
      { n: 1, start: 100, end: 136.9 },
      { n: 2, start: 151.7, end: 220 },
    ]);
    // Only the tracked part of the video; cuts outside it ignored.
    expect(shotsOf([5, 70], [28, 58], 0)).toEqual([{ n: 1, start: 28, end: 58 }]);
  });

  it("are read in parts no longer than the route allows", () => {
    expect(partsOf({ n: 1, start: 0, end: 700 })).toEqual([
      { start: 0, end: 300 },
      { start: 300, end: 600 },
      { start: 600, end: 700 },
    ]);
  });
});

describe("workload", () => {
  const a: Shot = { n: 1, start: 0, end: 90 };
  const b: Shot = { n: 2, start: 100, end: 160 };

  it("adds a player's tracks in a shot and leaves unnamed tracks out", () => {
    const r = shotResult(a, [
      { mappedShare: 1, seconds: 60, players: [metrics("josh", 100, 5.2, 1, 30), metrics(null, 300, 7, 4, 60)] },
      { mappedShare: 0.5, seconds: 30, players: [metrics("josh", 50, 6.1, 2, 20)] },
    ]);
    expect(r.mappedShare).toBeCloseTo(5 / 6);
    expect([...r.players.keys()]).toEqual(["josh"]);
    expect(r.players.get("josh")).toEqual({ distanceM: 150, topSpeedMs: 6.1, fastRuns: 3, mappedSec: 50 });
  });

  it("counts a point only for players on the field long enough", () => {
    expect(played({ distanceM: 5, topSpeedMs: null, fastRuns: 0, mappedSec: 4 }, a)).toBe(false);
    expect(played({ distanceM: 50, topSpeedMs: 4, fastRuns: 0, mappedSec: 12 }, a)).toBe(true);
    // A 20 s shot needs a third of it.
    expect(played({ distanceM: 30, topSpeedMs: 4, fastRuns: 0, mappedSec: 7 }, { n: 3, start: 0, end: 20 })).toBe(true);
  });

  it("totals the shots the coach counts as points", () => {
    const results = [
      shotResult(a, [{ mappedShare: 1, seconds: 90, players: [metrics("josh", 200, 6, 3, 80), metrics("ryan", 150, 5, 1, 80)] }]),
      shotResult(b, [{ mappedShare: 1, seconds: 60, players: [metrics("josh", 120, 6.5, 2, 50), metrics("ryan", 5, null, 0, 3)] }]),
    ];
    expect(workload(results, new Set([1, 2]))).toEqual([
      { playerId: "josh", points: 2, distanceM: 320, perPointM: 160, topSpeedMs: 6.5, fastRuns: 5, cuts: 0, cutsGraded: 0, cutsOnTime: 0 },
      // Ryan was barely on the field in shot 2: one point.
      { playerId: "ryan", points: 1, distanceM: 150, perPointM: 150, topSpeedMs: 5, fastRuns: 1, cuts: 0, cutsGraded: 0, cutsOnTime: 0 },
    ]);
    expect(lineGrid(results, new Set([1, 2]))).toEqual({
      shots: [a, b],
      rows: [
        { playerId: "josh", cells: [200, 120], points: 2 },
        { playerId: "ryan", cells: [150, null], points: 1 },
      ],
    });
    expect(lineGrid(results, new Set([2])).rows).toEqual([{ playerId: "josh", cells: [120], points: 1 }]);
    // Shot 1 left out (a drill).
    expect(workload(results, new Set([2]))).toEqual([{ playerId: "josh", points: 1, distanceM: 120, perPointM: 120, topSpeedMs: 6.5, fastRuns: 2, cuts: 0, cutsGraded: 0, cutsOnTime: 0 }]);
  });
});

describe("player stats", () => {
  const a: Shot = { n: 1, start: 0, end: 90 };
  const b: Shot = { n: 2, start: 100, end: 160 };
  const team = (spacingM2: number, controlShare: number, openSpaceM: number) => ({ spacingM2, controlShare, openSpaceM });
  const josh = (distanceM: number, mappedSec: number): NamedMetrics => ({
    trackId: 1,
    team: "A",
    distanceM,
    topSpeedMs: 6,
    mappedSec,
    coarseSec: 0,
    jumps: 0,
    fastRuns: 0,
    playerId: "josh",
  });

  it("adds cuts, matchups and team numbers across a shot's parts", () => {
    const r = shotResult(a, [
      {
        mappedShare: 1,
        seconds: 60,
        players: [josh(100, 50)],
        cuts: [{ playerId: "josh", n: 2, graded: 2, onTime: 1 }],
        matchups: [{ playerId: "josh", opponentId: "ryan", sec: 20 }],
        teams: { A: team(400, 0.6, 4), B: team(300, 0.4, 3) },
      },
      {
        mappedShare: 0.5,
        seconds: 60,
        players: [josh(50, 20)],
        cuts: [{ playerId: "josh", n: 1 }],
        matchups: [{ playerId: "josh", opponentId: "ryan", sec: 4 }, { playerId: "josh", opponentId: "kian", sec: 3 }],
        teams: { A: team(100, 0.3, 1), B: team(300, 0.7, 3) },
      },
    ]);
    expect(r.cuts.get("josh")).toBe(3);
    // Weighted by mapped seconds: 60 and 30.
    expect(r.teams.A.spacingM2).toBe(300);
    expect(r.teams.A.controlShare).toBeCloseTo(0.5);
    expect(workload([r], new Set([1]))[0]!.cuts).toBe(3);
    // The second part has no timing numbers (an older answer): only the first part's are counted.
    expect(workload([r], new Set([1]))[0]).toMatchObject({ cutsGraded: 2, cutsOnTime: 1 });
    // Kian's 3 s is under the 5 s floor.
    expect(matchupsOver([r], new Set([1])).get("josh")).toEqual([{ playerId: "josh", opponentId: "ryan", sec: 24 }]);
    expect(matchupsOver([r], new Set())).toEqual(new Map());
    expect(teamsByShot([r], new Set([1]))).toEqual([{ shot: a, teams: r.teams }]);
  });

  it("counts throws and catches in the counted shots", () => {
    const end = (playerId: string | null): ThrowEnd => ({ trackId: null, playerId }) as ThrowEnd;
    const t = (startSec: number, thrower: string | null, receiver: string | null, incomplete = false) =>
      ({ flightId: startSec, startSec, releaseSec: null, thrower: end(thrower), receiver: end(receiver), incomplete }) as unknown as Throw;
    const throws = [t(10, "josh", "ryan"), t(20, "ryan", "josh"), t(30, "josh", null, true), t(40, "josh", null), t(120, "josh", "ryan")];
    const s = throwStats(throws, [a, b], new Set([1]));
    const none = { meanCompletedM: null, longestCompletedM: null };
    expect(s.get("josh")).toEqual({ playerId: "josh", thrown: 3, completed: 1, incomplete: 1, caught: 1, ...none });
    expect(s.get("ryan")).toEqual({ playerId: "ryan", thrown: 1, completed: 1, incomplete: 0, caught: 1, ...none });
    // Lengths count for completed throws only: the incomplete one (30) and the uncounted shot's (120) are left out.
    const measured = throwStats(throws, [a, b], new Set([1]), new Map([[10, 20], [20, 35], [30, 50], [120, 60]]));
    expect(measured.get("josh")).toMatchObject({ meanCompletedM: 20, longestCompletedM: 20 });
    expect(measured.get("ryan")).toMatchObject({ meanCompletedM: 35, longestCompletedM: 35 });
  });

  it("keeps each flight's length once across shots", () => {
    const r1 = shotResult(a, [{ mappedShare: 1, seconds: 60, players: [], throwLengths: [{ flightId: 1, m: 20 }] }]);
    const r2 = shotResult(b, [{ mappedShare: 1, seconds: 60, players: [], throwLengths: [{ flightId: 1, m: 25 }, { flightId: 2, m: 30 }] }]);
    expect(lengthsOver([r1, r2])).toEqual(new Map([[1, 20], [2, 30]]));
  });
});
