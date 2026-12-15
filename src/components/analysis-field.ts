import { api } from "@/lib/api";
import { FIELDS, type FieldId } from "@/tracking/field";
import { goalStretches, pullFrom } from "@/tracking/goals";
import { shotResult, workload, matchupsOver, type ShotPart, type ShotResult } from "@/tracking/workload";
import type { Throw } from "@/tracking/throws";
import type { ThrowOnField } from "@/tracking/field-map";
import type { CardRun } from "@/tracking/game-view";
import type { FieldSample } from "@/tracking/field-metrics";
import type { TrackingRunInfo } from "@/tracking/types";
import { countedGoals, type FilmGoal } from "@/lib/goals";
import type { Section } from "@/lib/sections";
import { gameEntries, type AnalyticsData, type Kits } from "@/tracking/analytics";

export async function measure(film: string, run: TrackingRunInfo, start: number, flights: Throw[], kits: Kits, signal: AbortSignal, cards = false) {
  const results: ShotResult[] = [], runs: CardRun[] = [];
  type Window = { runId: string; field: FieldId; fieldThrows: ThrowOnField[] };
  type Part = Window & (ShotPart & { samples: FieldSample[] } | { runs: CardRun[] });
  let cardField: FieldId | undefined;
  const mapped = new Map<number,ThrowOnField>();
  const pulls = new Set<number>(), goals = new Set<number>();
  const heat = { A: new Uint32Array(32*12), B:new Uint32Array(32*12) };
  const offset = run.youtubeOffsetSec, end = run.trackedSpan[1]+offset;
  const edges = [...run.sceneCuts.map(t=>t+offset),end];
  const byField = new Map<FieldId,Map<number,ThrowOnField>>();
  // Keep windows bounded, moving a split to just before the throw so each flight is counted once.
  for (let from=Math.max(start,run.trackedSpan[0]+offset);from<end;) {
    let to = Math.min(end,from+240);
    const crossing = flights.find(t => t.startSec<to && t.endSec>to && t.startSec>from+200);
    if (crossing) to=crossing.startSec-.2;
    const part = await api<Part>(
      `/api/films/${film}/tracking/field/metrics?${cards ? "cards" : "analytics"}=1&from=${from}&to=${to}`,{signal});
    if (part.runId !== run.id) throw Error("Tracking changed. Reload to measure again.");
    const field = FIELDS[part.field];
    const group = byField.get(field.id) ?? new Map<number,ThrowOnField>();
    byField.set(field.id,group);
    for (const t of part.fieldThrows ?? []) {
      mapped.set(t.flightId,t);
      group.set(t.flightId,t);
      if (pullFrom(field,t)) pulls.add(t.flightId);
    }
    if ("runs" in part) {
      if (part.runs.length) cardField ??= part.field;
      runs.push(...part.runs);
      from = to;
      continue;
    }
    for (const s of part.samples) for (const p of s.positions) {
      const x=Math.floor(p.at[0]/field.length*32), y=Math.floor(p.at[1]/field.width*12);
      if (p.team && x>=0 && x<32 && y>=0 && y<12) heat[p.team][y*32+x]!++;
    }
    results.push(shotResult({start:from,end:to,n:results.length+1},[{...part,seconds:to-from,
      players:part.players.map(p=>({...p,playerId:p.playerId??kits[p.trackId]?.code??null}))}]));
    from=to;
  }
  for (const [field,group] of byField) for (const s of goalStretches(flights.filter(f=>f.startSec>=start),group,FIELDS[field],edges)) {
    if (s.likely) goals.add(s.likely.flightId);
  }
  const counted=new Set(results.map(r=>r.shot.n));
  return {mapped,pulls,goals,heat,runs,cardField,players:workload(results,counted),pairs:matchupsOver(results,counted)};
}

/** Every play of the film, as the Stats tab and the Game view count them; `m` is null until the field is measured. */
export function filmEntries(run: TrackingRunInfo, {review,kits}: AnalyticsData, throws: Throw[], goals: FilmGoal[], sections: Section[], m: Awaited<ReturnType<typeof measure>>|null) {
  const cuts=run.sceneCuts.map(t=>t+run.youtubeOffsetSec);
  const marks=[...countedGoals(goals,sections),...goals.filter(g=>g.verdict==="not_goal")];
  return {cuts,entries:gameEntries(run.id,review,kits,throws,marks,m?.mapped??new Map(),m?.goals??new Set(),m?.pulls??new Set(),cuts)};
}
