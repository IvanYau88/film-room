/** The coach's game book. Times are always YouTube seconds, yardage is never inferred from image pixels. */
import { z } from "zod";
import type { ThrowOnField } from "./field-map";
import type { FilmGoal } from "@/lib/goals";
import type { Throw, ThrowEnd } from "./throws";
import type { Team } from "./field-metrics";

export const outcomes = {
  complete: "Completion", goal: "Goal", incomplete: "Incomplete", away: "Throwaway",
  out: "Out of bounds", drop: "Drop", block: "Block", interception: "Interception",
  callahan: "Callahan", stall: "Stall", pull: "Pull", pickup: "Pickup", ignore: "Not a play",
};
export type Outcome = keyof typeof outcomes;
const clock = z.number().min(0).max(86400);
const person = z.union([z.uuid(), z.string().regex(/^[LDU][1-9]\d{0,7}$/)]).nullable();
const side = z.enum(["A","B"]);
const direction = z.enum(["A","B","unknown"]);
const eventSchema = z.object({
  key: z.string().max(120), start: clock, end: clock, team: side.nullable(),
  from: person, to: person, defender: person, kind: z.enum(Object.keys(outcomes) as [Outcome,...Outcome[]]),
  attack: direction, gain: z.number().min(-130).max(130).nullable(),
  lateral: z.number().min(0).max(90).nullable(), stallCount: z.int().min(0).max(10).nullable(),
}).refine(e => e.end >= e.start && (e.kind === "ignore" || (
  e.team !== null && (!e.from || e.from !== e.to) &&
  (!["block","interception","callahan"].includes(e.kind) || (!!e.defender && e.defender !== e.from && e.defender !== e.to)) &&
  (e.kind !== "drop" || !!e.to)
)), "Check the team, times and players for this outcome.");
export const reviewSchema = z.object({
  start: clock, season: z.string().trim().min(1).max(48), lightAttacks: direction,
  edits: z.array(eventSchema).max(3000),
}).refine(r => new Set(r.edits.map(e => e.key)).size === r.edits.length, "Duplicate plays.");
export type Review = z.infer<typeof reviewSchema>;
export type Play = z.infer<typeof eventSchema>;
export type Entry = Play & { checked: boolean; reason: string; flight?: number };
/** An unnamed stretch's working label (L1, D3, U2), and the name on the track once an admin gives one. */
export type Kit = { code: string; team: Team | null; jersey: string | null; named: string | null };
export type Kits = Record<number, Kit>;
export const other = (t: Team) => t === "A" ? "B" : "A";
export const teamName = (t: Team | null) => t === "A" ? "Light" : t === "B" ? "Dark" : "Unknown";
export const blankPlay = (at: number, key: string): Play => ({
  key, start: at, end: at, from: null, to: null, defender: null, team: null, kind: "complete",
  gain: null, lateral: null, attack: "unknown", stallCount: null,
});
export function savedPlay(e: Play): Play {
  return eventSchema.parse(e);
}
export function forRun(review: Review, run: string | null) {
  return review.edits.filter(e => (e.key.startsWith("manual:") || e.key.startsWith(run + ":")) && e.start >= review.start);
}

export interface AnalyticsData {
  review: Review;
  revision: number;
  runId: string;
  kits: Kits;
  season: [string,Line][];
}

/** Only named players can be joined across games. Anonymous numbers restart on every run. */
export function seasonStats(games: {review:Review;runId:string|null}[]) {
  const totals = new Map<string,Line>();
  for (const {review,runId} of games) {
    const plays = forRun(review,runId);
    for (const [id,p] of summarize(plays).players) {
      if (!id.includes("-")) continue;
      const total = totals.get(id) ?? line();
      for (const key of Object.keys(total) as (keyof Line)[]) total[key]+=p[key];
      totals.set(id,total);
    }
  }
  return [...totals];
}

export function gameEntries(
  run: string, review: Review, kits: Kits, throws: Throw[], goals: FilmGoal[],
  mapped: Map<number, ThrowOnField>, possibleGoals: Set<number>, pulls: Set<number>, cuts: number[],
): Entry[] {
  const edits = new Map(review.edits.map(e => [e.key, e]));
  // Names live on the tracks (the Name tab); a code saved before its track was named reads as that name.
  const byCode = new Map(Object.values(kits).map(k => [k.code, k.named]));
  const named = (id: string | null) => (id && byCode.get(id)) || id;
  const kit = (p: ThrowEnd) => p.trackId === null ? undefined : kits[p.trackId];
  const who = (p: ThrowEnd) => p.playerId ?? kit(p)?.code ?? null;
  const active = throws.filter(t => (t.releaseSec ?? t.startSec) >= review.start).sort((a,b) => a.startSec - b.startSec);
  const marks = new Map<number,FilmGoal>();
  for (const g of goals) {
    if (g.atSec < review.start) continue;
    const near = active.filter(t => Math.abs(t.endSec - g.atSec) <= 1.5).sort((a,b) => Math.abs(a.endSec-g.atSec)-Math.abs(b.endSec-g.atSec));
    if (near[0]) marks.set(near[0].flightId,g);
  }
  const entries = active.map<Entry>((t,i) => {
    const key = [run,t.flightId,t.startSec,t.endSec].join(":");
    const saved = edits.get(key);
    edits.delete(key);
    // Who threw and who caught come from the throw itself, so the Throws tab and this list agree.
    if (saved) return { ...saved, from: t.thrower.playerId ?? named(saved.from),
      to: (["goal","complete"].includes(saved.kind) && t.receiver.playerId) || named(saved.to),
      defender: named(saved.defender), checked: true, reason: "Reviewed", flight: t.flightId };
    const next = active[i+1];
    const mark = marks.get(t.flightId);
    const scored = mark?.verdict === "goal";
    const from = (scored && mark.assistId) || who(t.thrower);
    const to = (scored && mark.scorerId) || who(t.receiver);
    const team = kit(t.thrower)?.team ?? null;
    const target = kit(t.receiver)?.team;
    const follows = !!next && !!to && who(next.thrower) === to && next.startSec >= t.endSec && next.startSec - t.endSec <= 8 &&
      !cuts.some(c => c > t.endSec && c <= next.startSec);
    const doubtful = !from || !to || from === to || !team || (!t.receiverPicked && (!target || target !== team));
    const kind = scored ? "goal" : t.incomplete ? "incomplete" : pulls.has(t.flightId) ? "pull" :
      !mark && possibleGoals.has(t.flightId) ? "goal" : "complete";
    const duplicate = active.slice(Math.max(0,i-4),i).some(p =>
      Math.min(p.endSec,t.endSec)-t.startSec > .5*Math.min(p.endSec-p.startSec,t.endSec-t.startSec));
    const reason = scored ? "Marked goal" : duplicate ? "Same throw twice?" : t.incomplete ? "Check cause" : kind === "pull" ? "Possible pull" :
      kind === "goal" ? "Possible goal" : doubtful ? "Check who threw" : follows ? "Receiver throws next" : "Check catch";
    return { ...blankPlay(t.releaseSec ?? t.startSec,key), end:t.endSec, team, from, to, kind, reason,
      checked:false, flight:t.flightId };
  }).filter(e=>e.start>=review.start);
  for (const e of edits.values()) if (e.start>=review.start && e.key.startsWith("manual:")) {
    entries.push({ ...e, from:named(e.from), to:named(e.to), defender:named(e.defender), checked:true, reason:"Added" });
  }
  entries.sort((a,b) => a.start-b.start);
  let light = review.lightAttacks;
  for (const e of entries) {
    if (e.kind === "ignore") continue;
    if (e.attack !== "unknown" && e.team) light = e.team === "A" ? e.attack : other(e.attack);
    const end = !e.team || light === "unknown" ? "unknown" : e.team === "A" ? light : other(light);
    const m = e.flight !== undefined ? mapped.get(e.flight) : undefined;
    if (m && ["goal","complete"].includes(e.kind)) {
      e.lateral ??= Math.abs(m.to[1]-m.from[1])/0.9144;
      if (end !== "unknown") e.gain ??= (m.to[0]-m.from[0])*(end === "B" ? 1 : -1)/0.9144;
    }
    if ((e.checked || e.reason === "Marked goal") && (e.kind === "goal" || e.kind === "callahan") && light !== "unknown") light = other(light);
  }
  return entries;
}

function line() {
  return { attempts:0, completed:0, catches:0, targets:0, goals:0, assists:0, hockey:0,
    ds:0, blocks:0, interceptions:0, callahans:0, forced:0, drops:0, away:0, out:0, stalls:0,
    turnovers:0, touches:0, hold:0, holdsTimed:0, stallsSeen:0, stallSum:0,
    positive:0, negative:0, net:0, mapped:0, lateral:0, across:0, distance:0, distances:0,
    receiving:0, receptions:0, possessions:0, holds:0, breaks:0, offensivePoints:0, defensivePoints:0 };
}
export type Line = ReturnType<typeof line>;
/** The map and counts must skip the same uncertain or repeated throws. */
export function doubtfulThrow(reason: unknown) {
  return reason === "Check who threw" || reason === "Same throw twice?";
}

export function summarize(entries: Play[], cuts: number[] = []) {
  const teams = { A:line(), B:line() }, players = new Map<string,Line>();
  const links = new Map<string, { from:string; to:string; count:number; gain:number; mapped:number }>();
  const player = (id:string|null) => {
    if (!id) return line();
    if (!players.has(id)) players.set(id,line());
    return players.get(id)!;
  };
  let receiving: Team|null = null, possession: Team|null = null, last: Play|null = null;
  for (const e of [...entries].sort((a,b) => a.start-b.start)) {
    if (e.kind === "ignore") continue;
    const { team, kind } = e;
    if (!team || ("reason" in e && doubtfulThrow(e.reason))) {
      last = possession = receiving = null;
      continue;
    }
    const T=teams[team], D=teams[other(team)];
    if (last && cuts.some(t => t > last!.end && t <= e.start)) last = possession = receiving = null;
    if (kind === "pull") {
      receiving = other(team); possession = last = null;
      D.offensivePoints++; T.defensivePoints++;
      continue;
    }
    const P=player(e.from), R=player(e.to), B=player(e.defender);
    const held = last && e.start-last.end;
    const linked = last && last.team===team && last.to===e.from && !!e.from && held!==null && held>=0 && held<=12;
    if (possession !== team) { T.possessions++; possession=team; }
    if (!linked) { P.touches++; T.touches++; }
    if (kind==="pickup") { last={...e,from:null,to:e.from}; continue; }
    if (linked && held!==null) for (const p of [T,P]) {p.hold+=held; p.holdsTimed++;}
    if (e.stallCount!==null) for (const p of [T,P]) {p.stallSum+=e.stallCount; p.stallsSeen++;}
    if (kind!=="stall") { T.attempts++; P.attempts++; if (e.to) { R.targets++; T.targets++; } }
    if (kind==="complete" || kind==="goal") {
      for (const p of [P,T]) {
        p.completed++;
        if (e.gain!==null) {
          p.mapped++; p.net+=e.gain; p.positive+=Math.max(0,e.gain); p.negative+=Math.min(0,e.gain);
        }
        if (e.lateral!==null) {p.lateral+=e.lateral; p.across++;}
        if (e.gain!==null && e.lateral!==null) {p.distance+=Math.hypot(e.gain,e.lateral); p.distances++;}
      }
      for (const p of [R,T]) {
        p.catches++; p.touches++;
        if (e.gain!==null) {p.receiving+=e.gain; p.receptions++;}
      }
      if (e.from && e.to) {
        const key = e.from+"/"+e.to;
        const pair = links.get(key) ?? {from:e.from,to:e.to,count:0,gain:0,mapped:0};
        pair.count++;
        if (e.gain!==null) {pair.gain+=e.gain; pair.mapped++;}
        links.set(key,pair);
      }
      if (kind==="complete") { last=e; continue; }
      if (linked && last?.from) {player(last.from).hockey++;T.hockey++;}
      R.goals++; P.assists++; T.assists++;
    } else {
      T.turnovers++; possession=null;
      if (kind==="drop") {R.drops++;R.turnovers++;T.drops++;}
      else if (kind!=="incomplete") {
        P.turnovers++;
        if (kind==="stall") {P.stalls++;T.stalls++;}
        if (kind==="away") {P.away++;T.away++;}
        if (kind==="out") {P.out++;T.out++;}
      }
      if (["block","interception","callahan"].includes(kind)) {
        for (const p of [B,D]) {
          p.ds++; p.forced++;
          if (kind==="block") p.blocks++;
          else {p.interceptions++;p.touches++;}
        }
      }
      last=null;
      if (kind==="interception" || kind==="callahan") {
        D.possessions++; possession=other(team);
        if (kind==="interception") last={...e,team:other(team),from:null,to:e.defender};
      }
      if (kind!=="callahan") continue;
      D.callahans++;B.callahans++;B.goals++;
    }
    const winner=kind==="callahan"?other(team):team;
    teams[winner].goals++;
    if (receiving) teams[winner][receiving===winner?"holds":"breaks"]++;
    possession=receiving=last=null;
  }
  return {teams,players,links:[...links.values()].sort((a,b)=>b.count-a.count)};
}
