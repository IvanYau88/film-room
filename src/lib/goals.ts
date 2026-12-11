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

/** Which side scored, for a game's running score; null in practice, where both sides are the team. */
export const GOAL_TEAMS = ["us", "them"] as const;
export type GoalTeam = (typeof GOAL_TEAMS)[number];

export interface FilmGoal {
  id: string;
  /** The catch that scored; for "not a goal", the moment the coach was offered. */
  atSec: number;
  verdict: GoalVerdict;
  source: GoalSource;
  scorerId: string | null;
  assistId: string | null;
  team: GoalTeam | null;
}
