"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { formatTime } from "@/lib/clip-range";
import { SECTION_LABELS, sectionOver, type Section } from "@/lib/sections";
import { isOurs } from "@/lib/teams";
import type { Player } from "@/lib/types";
import { FAST_RUN_MS } from "@/tracking/field-metrics";
import type { Throw } from "@/tracking/throws";
import {
  lengthsOver,
  lineGrid,
  matchupsOver,
  partsOf,
  shotResult,
  teamsByShot,

  throwStats,
  workload,
  type ShotPart,
  type Shot,
  type ShotResult,
  type ShotTeams,
} from "@/tracking/workload";
import { Fold } from "./fold";
import { distanceUnit, formatArea, formatDistance, formatSpeed, fromMetres } from "@/lib/units";
import { useUnits } from "./units";
import { Button } from "@/components/ui/button";

interface Props {
  filmId: string;
  shots: Shot[];
  roster: Player[];
  /** The film has at least one field anchor; without one there is nothing to measure. */
  anchored: boolean;
  /** YouTube time of each field anchor: a shot with none has no field map yet. */
  anchorTimes?: number[];
  /** Practice sections: each shot shows its section, and breaks are left out of the totals. */
  sections?: Section[];
  /** The film's throws, for throws and catches per player. */
  throws?: Throw[];
  /** A game against another team: the player numbers are for our team only. */
  ourTeamOnly?: boolean;
  /** An admin is told how to map the field and name players; a coach, who cannot, only what is missing. */
  admin: boolean;
  onGo: (t: number) => void;
}


/**
 * Workload by point: each drone shot measured on the field map, and per named player the points played, distance,
 * top speed and fast runs over the shots the coach counts (drills and breaks unticked).
 */
export function WorkloadPanel({ filmId, shots, roster, anchored, anchorTimes = [], sections = [], throws = [], ourTeamOnly = false, admin, onGo }: Props) {
  const [units] = useUnits();
  const dist = (m: number | null) => (m === null ? "-" : formatDistance(m, units));
  const [results, setResults] = useState<ShotResult[]>([]);
  // The coach's ticks and unticks; a shot with none follows its section (breaks are not workload).
  const [ticks, setTicks] = useState<Map<number, boolean>>(() => new Map());
  const sectionOf = (s: Shot) => sectionOver(sections, s.start, s.end);
  const counted = new Set(shots.filter((s) => ticks.get(s.n) ?? sectionOf(s)?.kind !== "break").map((s) => s.n));
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const names = new Map(roster.map((p) => [p.id, p.name]));

  const measure = async () => {
    setError(null);
    const done: ShotResult[] = [];
    try {
      for (const shot of shots) {
        setProgress(`Measuring shot ${shot.n} of ${shots.length}...`);
        const parts = [];
        for (const part of partsOf(shot)) {
          const m = await api<Omit<ShotPart, "seconds">>(`/api/films/${filmId}/tracking/field/metrics?from=${part.start}&to=${part.end}`);
          parts.push({
            mappedShare: m.mappedShare,
            seconds: part.end - part.start,
            players: m.players,
            matchups: m.matchups,
            cuts: m.cuts,
            fieldThrows: m.fieldThrows,
            teams: m.teams,
          });
        }
        done.push(shotResult(shot, parts));
        setResults([...done]);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not measure");
    } finally {
      setProgress(null);
    }
  };

  const toggle = (n: number) => setTicks((t) => new Map(t).set(n, !counted.has(n)));

  // In a game the numbers are for our team (`ourTeamOnly` in `src/lib/teams.ts`); opponents named on their
  // film are left out.
  const ours = new Set(roster.filter((p) => !ourTeamOnly || isOurs(p)).map((p) => p.id));
  const rows = workload(results, counted).filter((r) => ours.has(r.playerId));
  const grid = lineGrid(results, counted);
  const lines = { ...grid, rows: grid.rows.filter((r) => ours.has(r.playerId)) };
  const onWhom = matchupsOver(results, counted);
  const passing = throwStats(throws, shots, counted, lengthsOver(results));
  const teamRows = teamsByShot(results, counted);
  const unmapped = results.filter((r) => r.mappedShare < 0.5).map((r) => r.shot.n);

  return (
    <Fold
      id="workload"
      label="Workload"
      title={
        <h2 className="text-base font-semibold">
          Workload and player stats{" "}
          <span className="font-normal text-muted-foreground">
            ({shots.length} shot{shots.length === 1 ? "" : "s"})
          </span>
        </h2>
      }
      actions={
        <Button variant="outline" type="button" disabled={!anchored || progress !== null || shots.length === 0} onClick={measure}>
          {results.length ? "Measure again" : "Measure every shot"}
        </Button>
      }
    >
      <p className="mt-1 text-xs text-muted-foreground">
        Each drone shot is usually a point. Untick drills and breaks. Numbers are for named players, on the field map only, and
        are estimates; a fast run is {formatSpeed(FAST_RUN_MS, units, 0, "km/h")} or more.
        {!anchored && (admin ? " Map the field first (Field tab)." : " There are no numbers until an admin maps the field.")}
        {anchored && anchorTimes.length > 0 && ` ${shots.filter((s) => anchorTimes.some((t) => t >= s.start && t < s.end)).length} of ${shots.length} shots have field lines.`}
      </p>
      {progress && <p className="mt-1 text-xs text-muted-foreground">{progress}</p>}
      {error && (
        <p className="mt-1 text-sm text-negative" role="alert">
          {error}
        </p>
      )}

      <ul className="mt-2 flex flex-wrap gap-1.5 text-xs">
        {shots.map((s) => {
          const r = results.find((x) => x.shot.n === s.n);
          return (
            <li key={s.n} className="flex items-center gap-1 rounded-md border border-border px-1.5 py-1">
              <input
                type="checkbox"
                aria-label={`Count shot ${s.n} as a point`}
                checked={counted.has(s.n)}
                onChange={() => toggle(s.n)}
              />
              <button type="button" className="tnum font-mono text-primary underline" onClick={() => onGo(s.start)} title="Go to this shot">
                {s.n}. {formatTime(s.start)}
              </button>
              <span className="text-muted-foreground">{formatTime(s.end - s.start)}</span>
              {sectionOf(s) && <span className="text-muted-foreground">{SECTION_LABELS[sectionOf(s)!.kind]}</span>}
              {anchorTimes.some((t) => t >= s.start && t < s.end) ? (
                <span className="text-positive" title="This shot has field lines">
                  field mapped
                </span>
              ) : (
                <span className="text-muted-foreground" title={admin ? "No field lines in this shot yet: anchor a frame in it (Field tab)" : "No field lines in this shot yet"}>
                  no field
                </span>
              )}
              {r && r.mappedShare < 0.5 && <span className="text-muted-foreground">(not mapped)</span>}
            </li>
          );
        })}
      </ul>
      {unmapped.length > 0 && (
        <p className="mt-1 text-xs text-muted-foreground">
          Shot{unmapped.length === 1 ? "" : "s"} {unmapped.join(", ")} {unmapped.length === 1 ? "is" : "are"} mostly off the field map
          {admin ? `: anchor the field there for ${unmapped.length === 1 ? "its" : "their"} numbers.` : ", so most numbers are missing there."}
        </p>
      )}

      {rows.length > 0 && (
        <table className="mt-2 w-full text-left text-sm">
          <thead className="text-xs text-muted-foreground">
            <tr>
              <th className="font-normal">Player</th>
              <th className="font-normal">Points</th>
              <th className="font-normal">Distance</th>
              <th className="font-normal">Per point</th>
              <th className="font-normal">Top speed</th>
              <th className="font-normal">Fast runs</th>
              <th className="font-normal" title="Cuts, and how many were well timed: no better moment to go within a second either way">Cuts</th>
              <th className="font-normal" title="Completed of thrown (incomplete marked by you)">Throws</th>
              <th className="font-normal" title="Mean and longest field length of their completed throws, where the throw was on the field map">
                Throw length
              </th>
              <th className="font-normal">Catches</th>
              <th className="font-normal" title={`The opponent they were nearest to most, within ${formatDistance(5, units)}`}>Matched with</th>
            </tr>
          </thead>
          <tbody className="tnum">
            {rows.map((r) => (
              <tr key={r.playerId}>
                <td>{names.get(r.playerId) ?? "Unknown"}</td>
                <td>{r.points}</td>
                <td>{dist(r.distanceM)}</td>
                <td>{dist(r.perPointM)}</td>
                <td>{r.topSpeedMs === null ? "-" : formatSpeed(r.topSpeedMs, units)}</td>
                <td>{r.fastRuns}</td>
                <td>{r.cutsGraded > 0 ? `${r.cuts} (${r.cutsOnTime} on time)` : r.cuts}</td>
                <td>{passing.get(r.playerId) ? `${passing.get(r.playerId)!.completed}/${passing.get(r.playerId)!.thrown}` : "-"}</td>
                <td>
                  {passing.get(r.playerId)?.meanCompletedM != null
                    ? `${dist(passing.get(r.playerId)!.meanCompletedM!)} / ${dist(passing.get(r.playerId)!.longestCompletedM!)}`
                    : "-"}
                </td>
                <td>{passing.get(r.playerId)?.caught ?? 0}</td>
                <td className="text-xs">
                  {(onWhom.get(r.playerId) ?? [])
                    .slice(0, 2)
                    .map((m) => `${names.get(m.opponentId) ?? "Unknown"} ${Math.round(m.sec)}s`)
                    .join(", ") || "-"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {rows.length > 0 && (
        <p className="mt-1 text-xs text-muted-foreground">
          Throws count where you or the tracker named both players; the tracker&apos;s receiver is often a defender, so check
          receivers in Throws first. Matched with is the opponent each player was nearest (within {formatDistance(5, units)}) for longest: on
          defence their mark, on offence who marked them.
        </p>
      )}
      {lines.rows.length > 0 && lines.shots.length > 1 && <LinesTable lines={lines} names={names} onGo={onGo} />}
      {teamRows.length > 0 && <TeamsTable rows={teamRows} onGo={onGo} />}
      {results.length > 0 && rows.length === 0 && !progress && (
        <p className="mt-2 text-xs text-muted-foreground">No named players on the field map in the counted shots yet.{admin && " Name players first."}</p>
      )}
    </Fold>
  );
}

/** Who played each counted point: players down, shots across, their distance in each point they played. */
export function LinesTable({
  lines,
  names,
  onGo,
}: {
  lines: ReturnType<typeof lineGrid>;
  names: Map<string, string>;
  onGo: (t: number) => void;
}) {
  const [units] = useUnits();
  return (
    <div className="mt-3">
      <h3 className="text-sm font-semibold">Lines</h3>
      <p className="text-xs text-muted-foreground">Who played each counted point, with their distance in it ({distanceUnit(units)}).</p>
      <div className="mt-1 overflow-x-auto">
        <table className="text-left text-xs">
          <thead className="text-muted-foreground">
            <tr>
              <th className="pr-2 font-normal">Player</th>
              {lines.shots.map((shot) => (
                <th key={shot.n} className="px-1 text-center font-normal">
                  <button type="button" className="tnum text-primary underline" onClick={() => onGo(shot.start)} title={`Go to shot ${shot.n} (${formatTime(shot.start)})`}>
                    {shot.n}
                  </button>
                </th>
              ))}
              <th className="pl-2 font-normal">Points</th>
            </tr>
          </thead>
          <tbody className="tnum">
            {lines.rows.map((row) => (
              <tr key={row.playerId} className="border-t border-border">
                <td className="pr-2 text-sm">{names.get(row.playerId) ?? "Unknown"}</td>
                {row.cells.map((d, k) => (
                  <td key={lines.shots[k]!.n} className={`px-1 text-center ${d === null ? "text-muted-foreground" : "bg-primary/15"}`}>
                    {d === null ? "·" : Math.round(fromMetres(d, units))}
                  </td>
                ))}
                <td className="pl-2 text-sm">{row.points}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const pctOf = (v: number | null) => (v === null ? "-" : `${Math.round(v * 100)}%`);

/** Each counted point's team shape: spacing, space control and open space, team A then B. */
export function TeamsTable({ rows, onGo }: { rows: ShotTeams[]; onGo: (t: number) => void }) {
  const [units] = useUnits();
  return (
    <div className="mt-3">
      <h3 className="text-sm font-semibold">Teams by point</h3>
      <p className="text-xs text-muted-foreground">
        Teams are told apart by shirt colour. Spacing is the area the team covers, control the share of the field nearer
        to it, open the mean distance from its players to the nearest opponent.
      </p>
      <div className="mt-1 overflow-x-auto">
        <table className="text-left text-xs">
          <thead className="text-muted-foreground">
            <tr>
              <th className="pr-2 font-normal">Point</th>
              <th className="px-1 font-normal">Spacing A</th>
              <th className="px-1 font-normal">Spacing B</th>
              <th className="px-1 font-normal">Control A</th>
              <th className="px-1 font-normal">Control B</th>
              <th className="px-1 font-normal">Open A</th>
              <th className="px-1 font-normal">Open B</th>
            </tr>
          </thead>
          <tbody className="tnum">
            {rows.map(({ shot, teams }) => (
              <tr key={shot.n} className="border-t border-border">
                <td className="pr-2">
                  <button type="button" className="text-primary underline" onClick={() => onGo(shot.start)}>
                    {shot.n}. {formatTime(shot.start)}
                  </button>
                </td>
                <td className="px-1">{teams.A.spacingM2 === null ? "-" : formatArea(teams.A.spacingM2, units)}</td>
                <td className="px-1">{teams.B.spacingM2 === null ? "-" : formatArea(teams.B.spacingM2, units)}</td>
                <td className="px-1">{pctOf(teams.A.controlShare)}</td>
                <td className="px-1">{pctOf(teams.B.controlShare)}</td>
                <td className="px-1">{teams.A.openSpaceM === null ? "-" : formatDistance(teams.A.openSpaceM, units, 1)}</td>
                <td className="px-1">{teams.B.openSpaceM === null ? "-" : formatDistance(teams.B.openSpaceM, units, 1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
