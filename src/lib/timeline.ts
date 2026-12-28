import { runningScore, type FilmGoal } from "./goals";
import type { Section } from "./sections";

/** A stretch of the film between two marked goals, with the score during it. */
export interface PointSpan {
  startSec: number;
  endSec: number;
  label: string;
}

/**
 * The film cut at its counted goals: the score during each stretch in a game ("1-0", `teams` order), the point's
 * number in practice, where nobody keeps score. The last stretch runs to the end, so it shows the final score.
 * No goals marked, no points.
 */
export function pointSpans(goals: readonly FilmGoal[], sections: readonly Section[], teams: readonly string[], durationSec: number): PointSpan[] {
  const scored = runningScore(goals, sections, teams);
  if (!scored.length) return [];
  const scores = [teams.map(() => 0), ...scored.map((s) => s.score)];
  const cuts = [0, ...scored.map((s) => s.goal.atSec), durationSec];
  return scores
    .map((score, k) => ({ startSec: cuts[k]!, endSec: cuts[k + 1]!, label: teams.length >= 2 ? score.join("-") : `Point ${k + 1}` }))
    .filter((p) => p.endSec > p.startSec);
}

const TICK_STEPS = [15, 30, 60, 120, 300, 600, 900, 1800, 3600];
const MAX_TICKS = 10;

/** Round times to write along the film, at most ten; none so near the end that its time would run past it. */
export function rulerTicks(durationSec: number): number[] {
  const step = TICK_STEPS.find((s) => durationSec / s <= MAX_TICKS) ?? TICK_STEPS.at(-1)!;
  const ticks: number[] = [];
  for (let t = 0; t === 0 || t <= durationSec - step / 2; t += step) ticks.push(t);
  return ticks;
}
