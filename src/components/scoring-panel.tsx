"use client";

import { runningScore, scoringStats, type FilmGoal } from "@/lib/goals";
import type { Section } from "@/lib/sections";
import type { Player } from "@/lib/types";
import { Fold } from "./fold";

interface Props {
  goals: FilmGoal[];
  sections: Section[];
  /** The players whose numbers show: in a game, our team only (`ourTeamOnly`). */
  roster: Player[];
  /** The teams playing, two or more for the score (`filmTeams`). */
  teams: string[];
  /** An admin, who marks the goals in the Throws tab. */
  canMark: boolean;
}

/** Goals and assists per player, and the score in a game, from the goals the coach marked (End zone drills left out). */
export function ScoringPanel({ goals, sections, roster, teams, canMark }: Props) {
  const names = new Map(roster.map((p) => [p.id, p.name]));
  const rows = scoringStats(goals, sections).filter((r) => names.has(r.playerId));
  const score = teams.length >= 2 ? (runningScore(goals, sections, teams).at(-1)?.score ?? teams.map(() => 0)) : null;
  return (
    <Fold id="scoring" label="Goals and assists" title={<h2 className="text-base font-semibold">Goals and assists</h2>}>
      {score && (
        <p className="mt-1 text-sm">
          {teams.map((t, k) => (
            <span key={t}>
              {k > 0 && <span className="text-muted-foreground"> · </span>}
              {t || "Our team"} <span className="tnum font-semibold">{score[k]}</span>
            </span>
          ))}
        </p>
      )}
      {rows.length > 0 ? (
        <table className="mt-2 w-full text-left text-sm">
          <thead className="text-xs text-muted-foreground">
            <tr>
              <th className="font-normal">Player</th>
              <th className="font-normal">Goals</th>
              <th className="font-normal">Assists</th>
            </tr>
          </thead>
          <tbody className="tnum">
            {rows.map((r) => (
              <tr key={r.playerId}>
                <td>{names.get(r.playerId)}</td>
                <td>{r.goals}</td>
                <td>{r.assists}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="mt-1 text-xs text-muted-foreground">
          {canMark ? "No goals marked yet: mark them in the Throws tab." : "Goals show here once an admin marks them."}
        </p>
      )}
      <p className="mt-1 text-xs text-muted-foreground">Only marked goals count, and none from End zone drills.</p>
    </Fold>
  );
}
