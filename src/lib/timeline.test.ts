import { describe, expect, it } from "vitest";
import type { FilmGoal } from "./goals";
import { pointSpans, rulerTicks } from "./timeline";

const goal = (atSec: number, team: string | null, verdict: FilmGoal["verdict"] = "goal"): FilmGoal => ({
  id: String(atSec),
  atSec,
  verdict,
  source: "added",
  scorerId: null,
  assistId: null,
  team,
});

describe("pointSpans", () => {
  it("cuts a game at its goals, each stretch with the score during it and the last with the final score", () => {
    expect(pointSpans([goal(300, "Tern"), goal(100, "")], [], ["", "Tern"], 1000)).toEqual([
      { startSec: 0, endSec: 100, label: "0-0" },
      { startSec: 100, endSec: 300, label: "1-0" },
      { startSec: 300, endSec: 1000, label: "1-1" },
    ]);
  });

  it("numbers the points in practice, where nobody keeps score", () => {
    expect(pointSpans([goal(100, null)], [], [""], 200).map((p) => p.label)).toEqual(["Point 1", "Point 2"]);
  });

  it("has no points before a goal is marked, and none from an answer of not a goal or an end zone drill", () => {
    expect(pointSpans([], [], [""], 200)).toEqual([]);
    expect(pointSpans([goal(50, null, "not_goal")], [], [""], 200)).toEqual([]);
    expect(pointSpans([goal(50, null)], [{ startSec: 0, endSec: 60, kind: "endzone" }], [""], 200)).toEqual([]);
  });

  it("drops the empty stretch after a goal on the film's last moment", () => {
    expect(pointSpans([goal(200, null)], [], [""], 200)).toEqual([{ startSec: 0, endSec: 200, label: "Point 1" }]);
  });
});

describe("rulerTicks", () => {
  it("writes round times, at most ten and none past the end", () => {
    expect(rulerTicks(45)).toEqual([0, 15, 30]);
    expect(rulerTicks(1120)).toEqual([0, 120, 240, 360, 480, 600, 720, 840, 960]);
    for (const sec of [1, 45, 600, 1120, 5400, 9000, 36000]) {
      const ticks = rulerTicks(sec);
      expect(ticks.length).toBeLessThanOrEqual(10);
      expect(ticks.at(-1)!).toBeLessThan(sec);
    }
  });
});
