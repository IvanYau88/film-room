"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { formatTime } from "@/lib/clip-range";
import { runningScore, type FilmGoal, type GoalSource } from "@/lib/goals";
import type { Section } from "@/lib/sections";
import { teamOf } from "@/lib/teams";
import type { Player } from "@/lib/types";
import { fieldSpec, type FieldId } from "@/tracking/field";
import type { ThrowOnField } from "@/tracking/field-map";
import { GOAL_MATCH_SEC, goalStretches, goalWindows, openStretches, prefillGoal, type GoalStretch } from "@/tracking/goals";
import type { Throw } from "@/tracking/throws";
import { Fold } from "./fold";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/input";

/** A goal being marked or changed. */
export type GoalDraft = Omit<FilmGoal, "id"> & { id?: string };

interface Props {
  filmId: string;
  /** The players who can score in this film. */
  roster: Player[];
  /** The teams playing, two or more for a game's running score (`filmTeams`). */
  teams: string[];
  sections: Section[];
  goals: FilmGoal[];
  throws: Throw[];
  /** The tracked film on the YouTube clock, and where it cuts to another shot. */
  span: [number, number];
  cuts: number[];
  /** The field is mapped somewhere, so the throws can be placed on it. */
  mapped: boolean;
  /** The video's time now. */
  nowSec: number;
  busy: boolean;
  /** An admin, who gets the film ready: finds and marks the goals. A coach reads them. */
  canMark: boolean;
  onGo: (t: number) => void;
  onSave: (goal: GoalDraft) => Promise<boolean>;
  onDelete: (goal: FilmGoal) => void;
}

const teamName = (team: string) => team || "Our team";
/** The team select's "none yet": our own team's name is "", so the empty value is taken. */
const NO_TEAM = "\u0000";

/**
 * The film's goals: the stretches where the tracking says a point ended in a goal, for the coach to answer, and
 * the goals they marked. Nothing is a goal until the coach says so (`src/tracking/goals.ts`).
 */
export function GoalsPanel({ filmId, roster, teams, sections, goals, throws, span, cuts, mapped, nowSec, busy, canMark, onGo, onSave, onDelete }: Props) {
  const [stretches, setStretches] = useState<GoalStretch[] | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<GoalDraft | null>(null);
  const names = new Map(roster.map((p) => [p.id, p.name]));
  const game = teams.length >= 2;

  const find = async () => {
    setError(null);
    const onField = new Map<number, ThrowOnField>();
    let fieldId: FieldId | null = null;
    try {
      const windows = goalWindows(span[0], span[1]);
      for (const [k, w] of windows.entries()) {
        setProgress(`Reading the throws, ${k + 1} of ${windows.length}...`);
        const res = await api<{ field: FieldId; fieldThrows: ThrowOnField[] }>(
          `/api/films/${filmId}/tracking/field/throws?from=${w.start}&to=${w.end}`,
        );
        fieldId ??= res.field;
        for (const t of res.fieldThrows) if (!onField.has(t.flightId)) onField.set(t.flightId, t);
      }
      setStretches(fieldId ? goalStretches(throws, onField, fieldSpec(fieldId), [...cuts, span[1]]) : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not read the throws");
    } finally {
      setProgress(null);
    }
  };

  /** A new goal at `atSec`, with the scorer and assist from the throw there, for the coach to check. */
  const start = (atSec: number, source: GoalSource) => {
    const { scorerId, assistId } = prefillGoal(throws, atSec);
    const scorer = roster.find((p) => p.id === scorerId);
    setDraft({ atSec, verdict: "goal", source, scorerId, assistId, team: game && scorer && teams.includes(teamOf(scorer)) ? teamOf(scorer) : null });
  };

  const save = async () => {
    if (draft && (await onSave(draft))) setDraft(null);
  };

  const marked = goals.filter((g) => g.verdict === "goal");
  const open = stretches ? openStretches(stretches, goals) : [];
  const scoreAfter = new Map(runningScore(goals, sections, teams).map((r) => [r.goal.id, r.score]));
  const rows = [
    ...marked.map((g) => ({ at: g.atSec, goal: g, stretch: null })),
    ...open.map((s) => ({ at: s.from, goal: null, stretch: s })),
  ].sort((a, b) => a.at - b.at);
  // Where to stop in a stretch: just before the likely catch, else at its start.
  const goTo = (s: GoalStretch) => onGo(Math.max(0, (s.likely?.at ?? s.from + GOAL_MATCH_SEC) - GOAL_MATCH_SEC));
  const inStretch = (s: GoalStretch) => nowSec >= s.from - GOAL_MATCH_SEC && nowSec <= s.to + GOAL_MATCH_SEC;

  return (
    <Fold
      id="goals"
      label="Goals"
      title={
        <h2 className="text-base font-semibold">
          Goals <span className="font-normal text-muted-foreground">({marked.length})</span>
        </h2>
      }
      actions={
        canMark && (
          <span className="flex flex-wrap gap-2">
            <Button variant="outline" type="button" disabled={!mapped || progress !== null || busy} onClick={() => void find()}>
              {stretches ? "Find goals again" : "Find goals"}
            </Button>
            <Button variant="outline" type="button" disabled={busy} onClick={() => start(nowSec, "added")}>
              Add a goal at {formatTime(nowSec)}
            </Button>
          </span>
        )
      }
    >
      {canMark ? (
        <p className="mt-1 text-xs text-muted-foreground">
          After a goal the scoring team pulls, so each pull points back at a goal. The tracker cannot tell a catch from a
          drop, so nothing counts until you mark it: go to the stretch, pause on the catch, and press Goal here.
          {!mapped && " Goals can be found once the field is mapped; until then, add them by hand."}
        </p>
      ) : (
        <p className="mt-1 text-xs text-muted-foreground">The goals in this film, with who scored and who threw it.</p>
      )}
      {progress && <p className="mt-1 text-xs text-muted-foreground">{progress}</p>}
      {error && (
        <p className="mt-1 text-sm text-negative" role="alert">
          {error}
        </p>
      )}

      {draft && (
        <div className="mt-2 flex flex-wrap items-end gap-x-3 gap-y-2 rounded-lg border border-border p-2 text-sm" role="group" aria-label="Goal">
          <span className="flex items-center gap-2">
            <span>
              Goal at <span className="tnum font-mono">{formatTime(draft.atSec)}</span>
            </span>
            {Math.abs(draft.atSec - nowSec) >= 0.5 && (
              <Button variant="outline" type="button" className="min-h-9 px-2.5" onClick={() => setDraft({ ...draft, atSec: nowSec })}>
                Use {formatTime(nowSec)}
              </Button>
            )}
          </span>
          <label className="flex items-center gap-1 text-xs text-muted-foreground">
            <span>Scored by</span>
            <NativeSelect
              className="w-auto px-2"
              value={draft.scorerId ?? ""}
              onChange={(e) => {
                const scorer = roster.find((p) => p.id === e.target.value);
                const team = game && scorer && teams.includes(teamOf(scorer)) ? teamOf(scorer) : draft.team;
                setDraft({ ...draft, scorerId: scorer?.id ?? null, team, assistId: draft.assistId === scorer?.id ? null : draft.assistId });
              }}
            >
              <option value="">Not sure</option>
              {roster.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </NativeSelect>
          </label>
          <label className="flex items-center gap-1 text-xs text-muted-foreground">
            <span>Thrown by</span>
            <NativeSelect
              className="w-auto px-2"
              value={draft.assistId ?? ""}
              onChange={(e) => setDraft({ ...draft, assistId: e.target.value || null })}
            >
              <option value="">No assist</option>
              {roster
                .filter((p) => p.id !== draft.scorerId)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </NativeSelect>
          </label>
          {game && (
            <label className="flex items-center gap-1 text-xs text-muted-foreground">
              <span>For</span>
              <NativeSelect
                className="w-auto px-2"
                value={draft.team ?? NO_TEAM}
                onChange={(e) => setDraft({ ...draft, team: e.target.value === NO_TEAM ? null : e.target.value })}
              >
                <option value={NO_TEAM}>Pick a team</option>
                {teams.map((t) => (
                  <option key={t} value={t}>
                    {teamName(t)}
                  </option>
                ))}
              </NativeSelect>
            </label>
          )}
          <span className="flex gap-2">
            <Button type="button" disabled={busy || (game && draft.team === null)} onClick={() => void save()}>
              {draft.id ? "Save" : "Mark goal"}
            </Button>
            <Button variant="outline" type="button" onClick={() => setDraft(null)}>
              Cancel
            </Button>
          </span>
        </div>
      )}

      {rows.length > 0 ? (
        <ul className="mt-2 divide-y divide-border text-sm">
          {rows.map(({ goal, stretch }) =>
            goal ? (
              <li key={goal.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                <button type="button" className="tnum font-mono text-primary underline" onClick={() => onGo(Math.max(0, goal.atSec - GOAL_MATCH_SEC))} title="Go to this goal">
                  {formatTime(goal.atSec)}
                </button>
                <span className="min-w-0 flex-1">
                  <span className={goal.scorerId ? "font-medium" : "text-muted-foreground"}>{goal.scorerId ? (names.get(goal.scorerId) ?? "Unknown") : "Scorer not set"}</span>
                  {goal.assistId && <span className="text-muted-foreground"> from {names.get(goal.assistId) ?? "Unknown"}</span>}
                  {game && goal.team !== null && <span className="text-muted-foreground"> · {teamName(goal.team)}</span>}
                </span>
                {game && scoreAfter.get(goal.id) && <span className="tnum text-xs text-muted-foreground">{scoreAfter.get(goal.id)!.join(" - ")}</span>}
                {canMark && (
                  <>
                    <Button variant="outline" type="button" className="min-h-9 px-2.5" disabled={busy} onClick={() => setDraft({ ...goal })}>
                      Edit
                    </Button>
                    <Button variant="outline" type="button" className="min-h-9 px-2.5" disabled={busy} onClick={() => onDelete(goal)}>
                      Remove
                    </Button>
                  </>
                )}
              </li>
            ) : (
              <li key={`s${stretch!.from}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                <button type="button" className="tnum font-mono text-primary underline" onClick={() => goTo(stretch!)} title="Go to this stretch">
                  {formatTime(stretch!.from)}
                </button>
                <span className="min-w-0 flex-1 text-muted-foreground">
                  A goal between {formatTime(stretch!.from)} and {formatTime(stretch!.to)}?
                  {stretch!.likely && <> Likely the catch at {formatTime(stretch!.likely.at)}.</>}
                </span>
                <Button variant="outline"
                  type="button"
                  className="min-h-9 px-2.5"
                  disabled={busy}
                  onClick={() => start(inStretch(stretch!) ? nowSec : (stretch!.likely?.at ?? nowSec), stretch!.why)}
                  title={inStretch(stretch!) ? `Mark a goal at ${formatTime(nowSec)}` : "Mark a goal at the likely catch"}
                >
                  Goal here
                </Button>
                <Button variant="outline"
                  type="button"
                  className="min-h-9 px-2.5"
                  disabled={busy}
                  onClick={() =>
                    void onSave({ atSec: stretch!.likely?.at ?? stretch!.from, verdict: "not_goal", source: stretch!.why, scorerId: null, assistId: null, team: null })
                  }
                >
                  No goal
                </Button>
              </li>
            ),
          )}
        </ul>
      ) : (
        <p className="mt-2 text-xs text-muted-foreground">
          {!canMark ? "No goals marked in this film yet." : stretches ? "No goals found, and none marked. Add one at the video's time." : "No goals marked yet."}
        </p>
      )}
    </Fold>
  );
}
