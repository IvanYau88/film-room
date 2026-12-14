import { describe, expect, it } from "vitest";
import { countedGoals, runningScore, scoringStats, type FilmGoal } from "./goals";

const goal = (atSec: number, scorerId: string | null, assistId: string | null, team: string | null = null, verdict: FilmGoal["verdict"] = "goal"): FilmGoal => ({
  id: `g${atSec}`,
  atSec,
  verdict,
  source: "pull",
  scorerId,
  assistId,
  team,
});

describe("goals that count", () => {
  it("leaves out answers of no goal and goals in End zone drills", () => {
    const goals = [goal(500, "ana", "ben"), goal(20, "ben", null), goal(300, null, null, null, "not_goal"), goal(700, "cy", "ana")];
    const sections = [{ startSec: 650, endSec: 800, kind: "endzone" as const }];
    expect(countedGoals(goals, sections).map((g) => g.atSec)).toEqual([20, 500]);
  });
});

describe("running score", () => {
  it("adds up each team's goals in film order", () => {
    const goals = [goal(30, "a", null, "Dreadnought"), goal(10, "b", null, "Texas BBQ"), goal(50, "c", null, "Texas BBQ")];
    expect(runningScore(goals, [], ["Texas BBQ", "Dreadnought"]).map((r) => r.score)).toEqual([
      [1, 0],
      [1, 1],
      [2, 1],
    ]);
  });
});

describe("goals and assists", () => {
  it("counts each player's goals and assists, busiest first", () => {
    const goals = [goal(10, "ana", "ben"), goal(20, "ben", "ana"), goal(30, "ana", null), goal(40, null, "cy")];
    expect(scoringStats(goals, [])).toEqual([
      { playerId: "ana", goals: 2, assists: 1 },
      { playerId: "ben", goals: 1, assists: 1 },
      { playerId: "cy", goals: 0, assists: 1 },
    ]);
  });
});
