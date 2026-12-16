"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { formatTime } from "@/lib/clip-range";
import { formatDistance, type Units } from "@/lib/units";
import { teamName } from "@/tracking/analytics";
import type { Team } from "@/tracking/field-metrics";
import { HEAT_CELL_M, heatSize, similarRows, type TacticPlayer, type TacticRow, type TacticsAnswer } from "@/tracking/tactics-read";
import type { StackKind } from "@/tracking/tactics";
import { partsOf, type Shot } from "@/tracking/workload";
import { Button } from "@/components/ui/button";
import { Fold } from "./fold";
import { useUnits } from "./units";

interface Props {
  filmId: string;
  shots: Shot[];
  /** The shot being watched, YouTube seconds. */
  shot: { start: number; end: number } | null;
  names: ReadonlyMap<string, string>;
  /** The coach marked the other team, so shirts say who is on which side. */
  twoTeams: boolean;
  onGo: (t: number) => void;
}

const STACK_NAMES: Record<StackKind, string> = { vert: "Vert stack", side: "Side stack", ho: "Ho stack", split: "Split stack", none: "No set" };
/** The video is shown from this long before a moment. */
const LEAD_SEC = 1;

const nameOf = (p: TacticPlayer, names: ReadonlyMap<string, string>) => (p.playerId && names.get(p.playerId)) || "unnamed player";

/** What a row says under its title, in the coach's units. */
export function rowNotes(r: TacticRow, names: ReadonlyMap<string, string>, units: Units): string[] {
  const out: string[] = [];
  const { stack } = r;
  if (stack.kind !== "none" && stack.meanGap !== null && stack.minGap !== null) {
    out.push(`Spaced ${formatDistance(stack.meanGap, units, 1)} apart ${stack.kind === "vert" || stack.kind === "side" ? "down" : "across"} the field, tightest gap ${formatDistance(stack.minGap, units, 1)}`);
  }
  if (r.thrownTo && r.best) {
    out.push(
      r.thrownTo.rank === 1
        ? `Thrown to the most open player (${formatDistance(r.thrownTo.openM, units, 1)} from a defender)`
        : `Thrown to number ${r.thrownTo.rank} of ${r.thrownTo.of} for openness. Most open: ${nameOf(r.best.player, names)}, ${formatDistance(r.best.openM, units, 1)} from a defender, a ${formatDistance(r.best.throwM, units)} throw`,
    );
  }
  return out;
}

const FieldLines = ({ field }: { field: TacticsAnswer["field"] }) => (
  <>
    <rect x={0} y={0} width={field.length} height={field.width} fill="none" stroke="currentColor" strokeOpacity={0.5} strokeWidth={0.4} />
    {field.endzone > 0 &&
      [field.endzone, field.length - field.endzone].map((x) => (
        <line key={x} x1={x} x2={x} y1={0} y2={field.width} stroke="currentColor" strokeOpacity={0.5} strokeWidth={0.4} />
      ))}
  </>
);

/** Where everyone was at the throw: the offence filled, its stack joined up, the defence hollow. */
function Picture({ row, field }: { row: TacticRow; field: TacticsAnswer["field"] }) {
  const { disc, holder, offence, defence } = row.picture;
  const ids = new Map(offence.map((p) => [p.trackId, p]));
  const axis = row.stack.kind === "vert" || row.stack.kind === "side" ? 0 : 1;
  const stack = offence.filter((p) => p.inStack).sort((a, b) => a.at[axis] - b.at[axis]);
  const to = row.thrownTo && ids.get(row.thrownTo.player.trackId);
  return (
    <svg viewBox={`-2 -2 ${field.length + 4} ${field.width + 4}`} className="w-full text-muted-foreground" role="img" aria-label="Everyone's place at the throw, attacking right">
      <FieldLines field={field} />
      {stack.length > 1 && <polyline points={stack.map((p) => p.at.join(",")).join(" ")} fill="none" className="stroke-coaching" strokeWidth={0.8} strokeOpacity={0.8} />}
      {to && <line x1={disc[0]} y1={disc[1]} x2={to.at[0]} y2={to.at[1]} className="stroke-primary" strokeWidth={0.6} strokeDasharray="1.5 1" />}
      {defence.map((at, k) => (
        <circle key={k} cx={at[0]} cy={at[1]} r={1.1} fill="none" stroke="currentColor" strokeWidth={0.5} />
      ))}
      {offence.map((p) => (
        <circle key={p.trackId} cx={p.at[0]} cy={p.at[1]} r={1.3} className="fill-primary" />
      ))}
      <circle cx={disc[0]} cy={disc[1]} r={holder ? 1.3 : 0.8} className="fill-primary" />
      <circle cx={disc[0]} cy={disc[1]} r={2.3} fill="none" className="stroke-coaching" strokeWidth={0.7} />
    </svg>
  );
}

/** Where a team's players without the disc spent their time while it had it, attacking right. */
function Heat({ cells, field, team }: { cells: readonly number[]; field: TacticsAnswer["field"]; team: Team }) {
  const { cols } = heatSize(field);
  const max = Math.max(...cells);
  if (max <= 0) return null;
  return (
    <figure className="min-w-0 space-y-1">
      <figcaption className="text-xs text-muted-foreground">{teamName(team)} on offense, attacking right</figcaption>
      <svg viewBox={`-2 -2 ${field.length + 4} ${field.width + 4}`} className="w-full text-muted-foreground" role="img" aria-label={`Heat map: ${teamName(team)} on offense`}>
        {cells.map((sec, k) =>
          sec > 0 ? (
            <rect
              key={k}
              x={(k % cols) * HEAT_CELL_M}
              y={Math.floor(k / cols) * HEAT_CELL_M}
              width={Math.min(HEAT_CELL_M, field.length - (k % cols) * HEAT_CELL_M)}
              height={Math.min(HEAT_CELL_M, field.width - Math.floor(k / cols) * HEAT_CELL_M)}
              className="fill-primary"
              fillOpacity={0.08 + 0.85 * Math.sqrt(sec / max)}
            />
          ) : null,
        )}
        <FieldLines field={field} />
      </svg>
    </figure>
  );
}

function add(a: TacticsAnswer | null, b: TacticsAnswer): TacticsAnswer {
  if (!a || a.field.length !== b.field.length) return b;
  const seen = new Set(a.rows.map((r) => r.flightId));
  return {
    ...a,
    rows: [...a.rows, ...b.rows.filter((r) => !seen.has(r.flightId))].sort((x, y) => x.fromT - y.fromT),
    unsure: a.unsure + b.unsure,
    heat: { A: a.heat.A.map((v, k) => v + b.heat.A[k]!), B: a.heat.B.map((v, k) => v + b.heat.B[k]!) },
  };
}

type Show = "all" | "sets" | "clogs" | "missed";
const SHOWS: Record<Show, { label: string; keep: (r: TacticRow) => boolean }> = {
  all: { label: "All", keep: () => true },
  sets: { label: "Stacks", keep: (r) => r.stack.kind !== "none" },
  clogs: { label: "Clogged lanes", keep: (r) => r.clogs.length > 0 },
  missed: { label: "More open option", keep: (r) => r.thrownTo !== null && r.thrownTo.rank > 2 },
};

/**
 * Tactics (`src/tracking/tactics-read.ts`): for each stretch one player is known to hold the disc, the offence's
 * stack and its spacing, teammates standing in a cutter's lane, who was most open at the throw, and other moments
 * that looked the same. Measured on demand, nothing stored, nothing shown to players.
 */
export function TacticsPanel({ filmId, shots, shot, names, twoTeams, onGo }: Props) {
  const [units] = useUnits();
  const [answer, setAnswer] = useState<TacticsAnswer | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [show, setShow] = useState<Show>("all");
  const [like, setLike] = useState<TacticRow | null>(null);

  const read = async (over: readonly { start: number; end: number }[]) => {
    setError(null);
    setLike(null);
    setAnswer(null);
    let sum: TacticsAnswer | null = null;
    try {
      for (const [k, s] of over.entries()) {
        setProgress(over.length > 1 ? `Reading shot ${k + 1} of ${over.length}…` : "Reading…");
        for (const p of partsOf(s as Shot)) {
          sum = add(sum, await api<TacticsAnswer>(`/api/films/${filmId}/tracking/tactics?from=${p.start}&to=${p.end}`));
          setAnswer(sum);
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not read the tactics");
    } finally {
      setProgress(null);
    }
  };

  const similar = answer && like ? similarRows(like, answer.rows, answer.field.width) : null;
  const rows = similar ? similar.map((s) => s.row) : (answer?.rows.filter(SHOWS[show].keep) ?? []);

  return (
    <Fold id="tactics" label="Tactics" title={<h2 className="text-base font-semibold">Tactics (experimental)</h2>} className="text-sm">
      <div className="mt-2 space-y-3">
        <p className="text-xs text-muted-foreground">
          The stack, its spacing, clogged lanes and who was open, each time one player is known to have the disc. Worked out from where people stand, so
          check it on the film. It needs the field mapped, the disc tracked and two teams in different shirts.
        </p>
        {!twoTeams && <p className="text-xs text-muted-foreground">No other team is marked on this film, so it may mix up the two sides.</p>}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" type="button" disabled={progress !== null || !shot} onClick={() => shot && void read([shot])}>
            {shot ? `This shot (${formatTime(shot.start)})` : "Play a shot first"}
          </Button>
          <Button variant="outline" type="button" disabled={progress !== null || shots.length === 0} onClick={() => void read(shots)}>
            Whole film
          </Button>
          {progress && (
            <span className="self-center text-xs text-muted-foreground" role="status">
              {progress}
            </span>
          )}
        </div>
        {error && (
          <p className="text-negative" role="alert">
            {error}
          </p>
        )}
        {answer && !progress && answer.rows.length === 0 && (
          <p className="text-muted-foreground">Nothing to show: no throw here has a mapped field and a clear team with the disc.</p>
        )}
        {answer && answer.rows.length > 0 && (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <Heat cells={answer.heat.A} field={answer.field} team="A" />
              <Heat cells={answer.heat.B} field={answer.field} team="B" />
            </div>
            {similar && like ? (
              <div className="flex flex-wrap items-center gap-2">
                <span>Most like {formatTime(like.toT)}</span>
                <Button variant="outline" type="button" onClick={() => setLike(null)}>
                  Back to the list
                </Button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Show">
                {(Object.keys(SHOWS) as Show[]).map((k) => (
                  <Button key={k} variant={show === k ? "default" : "outline"} type="button" aria-pressed={show === k} onClick={() => setShow(k)}>
                    {SHOWS[k].label} ({answer.rows.filter(SHOWS[k].keep).length})
                  </Button>
                ))}
              </div>
            )}
            <ul className="space-y-2" aria-label="Tactics">
              {rows.map((r) => (
                <li key={r.flightId} className="space-y-2 rounded-lg border border-border p-2">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <button type="button" className="tnum font-mono text-primary underline" onClick={() => onGo(r.fromT - LEAD_SEC)}>
                        {formatTime(r.fromT)}
                      </button>
                      <span className="font-medium">{STACK_NAMES[r.stack.kind]}</span>
                      <span className="text-xs text-muted-foreground">{teamName(r.team)} has the disc</span>
                    </div>
                    {rowNotes(r, names, units).map((n) => (
                      <p key={n} className="text-xs text-muted-foreground">
                        {n}
                      </p>
                    ))}
                    {r.clogs.map((c) => (
                      <p key={`${c.cutter.trackId}:${c.blocker.trackId}:${c.fromT}`} className="text-xs">
                        <button type="button" className="tnum font-mono text-primary underline" onClick={() => onGo(c.fromT - LEAD_SEC)}>
                          {formatTime(c.fromT)}
                        </button>{" "}
                        Clogged lane: {nameOf(c.blocker, names)} stood in front of {nameOf(c.cutter, names)}&apos;s cut for {(c.toT - c.fromT).toFixed(1)} s
                      </p>
                    ))}
                    {!similar && answer.rows.length > 1 && (
                      <Button variant="outline" type="button" onClick={() => setLike(r)}>
                        Find similar
                      </Button>
                    )}
                  </div>
                  <Picture row={r} field={answer.field} />
                </li>
              ))}
            </ul>
            {answer.unsure > 0 && (
              <p className="text-xs text-muted-foreground">
                {answer.unsure} more {answer.unsure === 1 ? "throw was" : "throws were"} left out: it was not clear which team had the disc.
              </p>
            )}
          </>
        )}
      </div>
    </Fold>
  );
}
