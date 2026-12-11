import { sectionOver, type Section } from "./sections";

/**
 * Goals the coach marked on a film, in YouTube seconds so they belong to the film and survive a new tracking.
 * The app finds where a point ended in a goal (`src/tracking/goals.ts`); only the coach's click makes one. A
 * "not a goal" answer is kept too, so a stretch the coach turned down is not offered again.
 */
export const GOAL_VERDICTS = ["goal", "not_goal"] as const;
export type GoalVerdict = (typeof GOAL_VERDICTS)[number];

/** What led the coach there: a pull after the point, a cut after an end zone catch, or the coach alone. */
export const GOAL_SOURCES = ["pull", "cut", "added"] as const;
export type GoalSource = (typeof GOAL_SOURCES)[number];

export interface FilmGoal {
  id: string;
  /** The catch that scored; for "not a goal", the moment the coach was offered. */
  atSec: number;
  verdict: GoalVerdict;
  source: GoalSource;
  scorerId: string | null;
  assistId: string | null;
  /**
   * The team that scored, as in `players.team` ("" for our own team), on film with two teams playing (the
   * running score); null in practice, where both sides are the team.
   */
  team: string | null;
}

/** Goals that count: marked goals, in film order, leaving out End zone drills (they would swamp the totals). */
export function countedGoals(goals: readonly FilmGoal[], sections: readonly Section[]): FilmGoal[] {
  return goals
    .filter((g) => g.verdict === "goal" && sectionOver(sections, g.atSec, g.atSec + 0.001)?.kind !== "endzone")
    .sort((a, b) => a.atSec - b.atSec);
}

/** The score after each counted goal, per team in `teams` order. */
export function runningScore(goals: readonly FilmGoal[], sections: readonly Section[], teams: readonly string[]): { goal: FilmGoal; score: number[] }[] {
  const score = teams.map(() => 0);
  return countedGoals(goals, sections).map((goal) => {
    const k = goal.team === null ? -1 : teams.indexOf(goal.team);
    if (k >= 0) score[k]! += 1;
    return { goal, score: [...score] };
  });
}

export interface Scoring {
  playerId: string;
  goals: number;
  assists: number;
}

/** Goals and assists per player over the counted goals, most goals and assists first. */
export function scoringStats(goals: readonly FilmGoal[], sections: readonly Section[]): Scoring[] {
  const out = new Map<string, Scoring>();
  const row = (playerId: string) => out.get(playerId) ?? { playerId, goals: 0, assists: 0 };
  for (const g of countedGoals(goals, sections)) {
    if (g.scorerId) out.set(g.scorerId, { ...row(g.scorerId), goals: row(g.scorerId).goals + 1 });
    if (g.assistId) out.set(g.assistId, { ...row(g.assistId), assists: row(g.assistId).assists + 1 });
  }
  return [...out.values()].sort((a, b) => b.goals + b.assists - (a.goals + a.assists) || b.goals - a.goals);
}
