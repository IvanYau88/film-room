"use client";

import { useState } from "react";
import { useLoad } from "@/hooks/use-load";
import { api } from "@/lib/api";
import { formatTime } from "@/lib/clip-range";
import { countedGoals, type FilmGoal } from "@/lib/goals";
import type { Film, Player } from "@/lib/types";
import type { Section } from "@/lib/sections";
import type { Throw } from "@/tracking/throws";
import type { TrackingRunInfo } from "@/tracking/types";
import {
  blankPlay, gameEntries, outcomes, summarize, teamName, type AnalyticsData, type Entry, type Play, type Review,
} from "@/tracking/analytics";
import { measure } from "./analysis-field";
import { BoxScore, Table, fixed, exportRows } from "./analytics-table";
import { PlayEditor, selectClass } from "./play-editor";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

type Props = {
  run:TrackingRunInfo;film:Film;roster:Player[];data:AnalyticsData;onSave:(d:AnalyticsData)=>void;
  reload:()=>void;admin:boolean;throws:Throw[];goals:FilmGoal[];sections:Section[];version:string;
  anchored:boolean;now:number;onPlay:(start:number,end:number)=>void;onTab:(tab:"map"|"field")=>void;
  /** The shared stores changed: names on the tracks, who threw and caught, goals. */
  onNamed:()=>void;onThrows:(r:{throws:Throw[];drafted:number[]})=>void;onGoals:(goals:FilmGoal[])=>void;
};
const panel="panel min-w-0 space-y-3 rounded-xl p-3 text-sm";
const note="text-xs leading-5 text-muted-foreground";

export function Analytics({run,film,roster,data,onSave,reload,admin,throws,goals,sections,version,anchored,now,onPlay,onTab,onNamed,onThrows,onGoals}:Props) {
  const {kits,review,revision}=data;
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [editing,edit]=useState<Play|null>(null);
  const [filter,setFilter]=useState("check");
  const [checkedOnly,setCheckedOnly]=useState(false);
  const [limit,setLimit]=useState(30);
  const [code,setCode]=useState("");
  const [start,setStart]=useState(formatTime(review.start));
  const [season,setSeason]=useState(review.season);
  const [direction,setDirection]=useState(review.lightAttacks);
  const url=`/api/films/${film.id}/tracking/analytics`;
  const field=useLoad(anchored ? [run.id,version,review.start,run.youtubeOffsetSec].join("/") : null,
    signal=>measure(film.id,run,review.start,throws,kits,signal));
  const m=field.data;
  const cuts=run.sceneCuts.map(t=>t+run.youtubeOffsetSec);
  const marks=[...countedGoals(goals,sections),...goals.filter(g=>g.verdict==="not_goal")];
  const entries=gameEntries(run.id,review,kits,throws,marks,m?.mapped??new Map(),m?.goals??new Set(),m?.pulls??new Set(),cuts);
  const active=entries.filter(e=>e.kind!=="ignore");
  const unresolved=(e:Entry)=>!e.checked && (e.reason!=="Receiver throws next" || !e.team);
  const pending=active.filter(unresolved);
  const rows=entries.filter(e=>filter==="all" || (filter==="check" ? unresolved(e) : e.checked));
  const people=new Map(roster.map(p=>[p.id,p.name]));
  const label=(id:string|null)=>id ? people.get(id) ?? (id.includes("-")?"Former player":id) : "Unknown";
  const summary=summarize(checkedOnly?active.filter(e=>e.checked):active,cuts);
  const {A,B}=summary.teams;
  const allKits=Object.values(kits);
  const codes=allKits.map(k=>k.code);
  const hint=(jersey:string|null)=>{
    if (!jersey) return null;
    const matches=roster.filter(p=>p.number===jersey);
    return matches.length===1 ? matches[0]!.id : null;
  };
  const chosen=allKits.find(k=>k.code===code);
  const suggestion=hint(chosen?.jersey??null);
  const save=async(next:Review)=>{
    setError("");setBusy(true);
    try {
      const result=await api<{revision:number}>(url,{method:"PUT",body:{runId:run.id,revision,review:next}});
      onSave({...data,...result,review:next});
      edit(null);
      if(next.season!==review.season) reload();
      return true;
    } catch(e) {setError(e instanceof Error?e.message:"Could not save game"); return false;}
    finally {setBusy(false);}
  };
  const isPlayer=(id:string|null):id is string=>!!id && people.has(id);
  const throwsUrl=`/api/films/${film.id}/tracking/throws`;
  // A reviewed throw also sets who threw and who caught it, the same as picking them on the Throws tab.
  const syncThrow=async(play:Play)=>{
    const flight=entries.find(e=>e.key===play.key)?.flight;
    const t=throws.find(x=>x.flightId===flight);
    if (!t || play.kind==="ignore") return;
    const caught=play.kind==="goal" || play.kind==="complete";
    const picks=[
      ...(isPlayer(play.from) && play.from!==t.thrower.playerId ? [{flightId:t.flightId,thrower:{playerId:play.from}}] : []),
      ...(caught && isPlayer(play.to) && play.to!==t.receiver.playerId ? [{flightId:t.flightId,receiver:{playerId:play.to}}] :
        !caught && t.receiver.playerId ? [{flightId:t.flightId,receiver:"incomplete"}] : []),
    ];
    for (const body of picks) onThrows(await api<{throws:Throw[];drafted:number[]}>(throwsUrl,{method:"PUT",body}));
  };
  // A goal reviewed here is a goal mark, so the score and Stats count it once.
  const syncGoal=async(play:Play|undefined,was:Play|undefined)=>{
    const scores=(p?:Play)=>p?.kind==="goal" || p?.kind==="callahan";
    const at=(play??was)?.end;
    if (at===undefined) return;
    const near=goals.find(g=>g.verdict==="goal" && Math.abs(g.atSec-at)<=1.5);
    const goalsUrl=`/api/films/${film.id}/goals`;
    if (play && scores(play)) {
      const scorer=play.kind==="callahan"?play.defender:play.to, assist=play.kind==="callahan"?null:play.from;
      onGoals((await api<{goals:FilmGoal[]}>(goalsUrl,{method:"PUT",body:{
        ...(near?{id:near.id,atSec:near.atSec,source:near.source,team:near.team}:{atSec:play.end,source:"added",team:null}),
        verdict:"goal",scorerId:isPlayer(scorer)?scorer:null,assistId:isPlayer(assist)&&assist!==scorer?assist:null,
      }})).goals);
    } else if (scores(was) && near?.source==="added") {
      onGoals((await api<{goals:FilmGoal[]}>(`${goalsUrl}?id=${near.id}`,{method:"DELETE"})).goals);
    }
  };
  const settings=()=>{
    const fields=start.trim().split(":");
    if (!/^\d+(?::[0-5]\d){0,2}$/.test(start.trim())) return setError("Enter seconds or a time like 7:45.");
    const seconds=fields.reduce((n,v)=>n*60+Number(v),0);
    if (seconds>run.durationSec+run.youtubeOffsetSec || !season.trim()) return setError("Check the season and game start.");
    void save({...review,start:seconds,season:season.trim(),lightAttacks:direction});
  };
  const update=async(play?:Play)=>{
    if (!editing) return;
    const was:Play|undefined=review.edits.find(e=>e.key===editing.key) ?? entries.find(e=>e.key===editing.key);
    const edits=review.edits.filter(e=>e.key!==editing.key);
    if (play) edits.push(play);
    if (!await save({...review,edits})) return;
    try {
      if (play) await syncThrow(play);
      await syncGoal(play,was);
    } catch(e) {setError("The play is saved, but "+(e instanceof Error?e.message:"the throw or goal did not update")+".");}
  };
  // Matching a number names the track, the same as naming it on the video, so the name shows everywhere.
  const match=async(trackId:number,player:string)=>{
    setError("");setBusy(true);
    try {
      await api(`/api/films/${film.id}/tracking/labels`,{method:"PUT",body:{trackId,playerId:player||null,scope:"track",atSec:now}});
      onNamed();
    } catch(e) {setError(e instanceof Error?e.message:"Could not save the name");}
    finally {setBusy(false);}
  };
  const replay=(e:Play)=>onPlay(Math.max(review.start,e.start-2),e.end+2);
  const players=[...summary.players].sort((a,b)=>b[1].touches-a[1].touches);
  const seasonLines=new Map(data.season);
  const reviewed=summarize(active.filter(e=>e.checked),cuts);
  for (const [id,p] of reviewed.players) if (people.has(id)) {
    const total={...p};
    const before=seasonLines.get(id);
    if (before) for (const k of Object.keys(total) as (keyof typeof total)[]) total[k]+=before[k];
    seasonLines.set(id,total);
  }
  const present=new Set(entries.map(e=>e.key));
  const archived=review.edits.filter(e=>e.start>=review.start && !e.key.startsWith("manual:")&&!present.has(e.key));
  return <div className="min-w-0 space-y-3">
    <section className={panel}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">Game analytics</h2>
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={checkedOnly} onChange={ev=>setCheckedOnly(ev.target.checked)}/>Reviewed only
        </label>
      </div>
      <div className="flex items-center justify-between gap-3 border-y py-3">
        <span className="font-medium">Light</span>
        <span className="tnum text-2xl font-semibold">{A.goals} – {B.goals}</span>
        <span className="font-medium">Dark</span>
      </div>
      <p className={note}>{checkedOnly?"Reviewed plays":"Provisional"} from {formatTime(review.start)} · {A.attempts+B.attempts} throws · {A.mapped+B.mapped} with yards gained</p>
      <p className={note}>Unclear possession and overlapping flights stay out of totals. A missing play or a shirt change can affect the score.</p>
      {admin && <details>
        <summary className="cursor-pointer font-medium">Game start, direction and season</summary>
        <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
          <label>Game start<Input aria-label="Game start" value={start} onChange={e=>setStart(e.target.value)} placeholder="7:45"/></label>
          <label>Season<Input maxLength={48} value={season} onChange={e=>setSeason(e.target.value)}/></label>
          <label className="col-span-2">End Light attacks first
            <select className={selectClass} value={direction} onChange={e=>setDirection(e.target.value as Review["lightAttacks"])}>
              <option value="unknown">Not set · leave yards gained blank</option>
              <option value="A">Left end on the Map</option><option value="B">Right end on the Map</option>
            </select>
          </label>
          <p className={"col-span-2 "+note}>Direction flips after a reviewed goal. Left and right are as the Map shows them before Rotate. Correct it on any throw if the camera changes ends. The start applies to Analytics only.</p>
          <Button size="sm" disabled={busy} onClick={settings}>Save settings</Button>
        </div>
      </details>}
      {error && <p role="alert" className="text-negative">{error} <button onClick={reload} className="underline">Reload</button></p>}
    </section>
    <section className={panel}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">Review plays</h3>
        {admin && <Button size="sm" variant="outline" disabled={busy || now<review.start} onClick={()=>edit(blankPlay(Number(now.toFixed(2)),"manual:"+crypto.randomUUID()))}>Add at {formatTime(now)}</Button>}
      </div>
      {editing && <PlayEditor key={editing.key} initial={editing} codes={codes} roster={roster} busy={busy}
        onCancel={()=>edit(null)} onReset={review.edits.some(e=>e.key===editing.key)?()=>update():undefined} onSave={update}/>}
      <div className="flex items-center gap-2">
        <select aria-label="Filter plays" className={selectClass} value={filter} onChange={ev=>{setFilter(ev.target.value);setLimit(30);}}>
          <option value="check">Needs review ({pending.length})</option><option value="all">All ({entries.length})</option>
          <option value="done">Reviewed ({entries.filter(e=>e.checked).length})</option>
        </select>
        <Button size="sm" variant="ghost" disabled={!rows.length} onClick={()=>exportRows("Plays",rows.map(e=>({
          Release:e.start,End:e.end,Team:teamName(e.team),Thrower:label(e.from),Target:label(e.to),Outcome:outcomes[e.kind],
          Defender:e.defender?label(e.defender):"",Status:e.reason,"Yards gained":e.gain??"","Yards across":e.lateral??"",
        })))}>Export CSV</Button>
      </div>
      {!rows.length && <p className={note}>{!run.discTracked?"No disc pass on this film. Track again with throws enabled.":!entries.length?"No flights found after the game start. Add missed plays at the video time.":"No plays in this view."}</p>}
      <div className="max-h-80 divide-y overflow-auto">
        {rows.slice(0,limit).map(e=><div className="flex items-center gap-2 py-2" key={e.key}>
          <button type="button" className="tnum flex min-w-0 flex-1 items-center gap-3 text-left" onClick={()=>replay(e)} aria-label={"Replay "+formatTime(e.start)}>
            <span className="shrink-0 font-medium text-primary">{formatTime(e.start)}</span>
            <span className="min-w-0">
              <span className="block truncate">{label(e.from)} → {label(e.to)}</span>
              <span className={note}>{e.reason==="Check who threw" || e.reason==="Same throw twice?" ? e.reason :
                outcomes[e.kind]+" · "+e.reason}{e.gain!==null?" · "+fixed(e.gain)+" yd":""}</span>
            </span>
          </button>
          {admin && <Button size="sm" variant="outline" disabled={busy} onClick={()=>{
            const saved=review.edits.find(p=>p.key===e.key);
            edit(saved??{...e,kind:e.kind==="ignore"?"complete":e.kind,gain:null,lateral:null});
            replay(e);
          }}>{e.checked?"Edit":"Review"}</Button>}
        </div>)}
        {rows.length>limit && <Button variant="ghost" size="sm" onClick={()=>setLimit(limit+30)}>Show more</Button>}
      </div>
      {archived.length>0 && <p className={note}>{archived.length} reviews from older tracking or timing are excluded. <button className="underline" onClick={()=>exportRows("Previous reviews",archived.map(e=>({Time:e.end,Result:outcomes[e.kind],From:label(e.from),To:label(e.to)})))}>Export previous reviews</button></p>}
    </section>
    <section className={panel}>
      <BoxScore title="Teams" team rows={[[ "Light",A ],["Dark",B]]}/>
      <BoxScore title="Players" rows={players.map(([id,p])=>[label(id),p])}/>
      <p className={note}>Scroll across for yards, touches and defense. L and D are shirt estimates, U is unknown. Numbers may change after a cut. Holds and breaks require a logged pull.</p>
      {admin && <details>
        <summary className="cursor-pointer font-medium">Match a number to the roster</summary>
        <p className={"my-2 "+note}>Use the number shown on the video. This applies to that continuous stretch. A roster match or a previously reviewed jersey can suggest a name.</p>
        <select aria-label="Temporary number" className={selectClass} value={code} onChange={ev=>setCode(ev.target.value)}>
          <option value="">Choose a number</option>
          {allKits.map(k=><option key={k.code} value={k.code}>{k.code}{k.named?" · "+label(k.named):""}</option>)}
        </select>
        {chosen && <form key={code+":"+chosen.named} className="mt-2 space-y-2" onSubmit={ev=>{
          ev.preventDefault();
          const trackId=Number(Object.entries(kits).find(([,k])=>k===chosen)?.[0]);
          void match(trackId,String(new FormData(ev.currentTarget).get("player")??""));
        }}>
          {suggestion && <p>Jersey #{chosen.jersey} · {label(suggestion)}?</p>}
          <select aria-label="Roster name" name="player" defaultValue={chosen.named??suggestion??""} className={selectClass}>
            <option value="">No name</option>
            {roster.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <Button disabled={busy} size="sm">Save name</Button>
        </form>}
      </details>}
      <Table title="Connections" rows={summary.links.map(p=>({From:label(p.from),To:label(p.to),Caught:p.count,"Net yd":fixed(p.mapped?p.gain:null)}))}/>
    </section>
    <section className={panel}>
      <h3 className="font-semibold">Field coverage</h3>
      <p className={note}>{!anchored?"Confirm a field mapping to measure yards and movement.":field.loading?"Measuring the mapped sections in the background…":field.error??"Estimates use mapped sections only. Brighter bins show more player time."}</p>
      {m && <>
        {(["A","B"] as const).map(team=>{
          const bins=m.heat[team],peak=Math.max(1,...bins);
          return <div key={team}><p className={note}>{teamName(team)}</p>
            <svg viewBox="0 0 320 120" className="mt-1 w-full rounded border bg-muted" role="img" aria-label={teamName(team)+" heatmap"}>
              {Array.from(bins,(n,i)=>n>0?<rect key={i} x={(i%32)*10} y={Math.floor(i/32)*10} width="10" height="10" className="fill-primary" opacity={Math.sqrt(n/peak)}/>:null)}
            </svg></div>;
        })}
      </>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={()=>onTab("map")}>Map</Button>
        {admin && <Button size="sm" variant="outline" onClick={()=>onTab("field")}>Field setup</Button>}
      </div>
    </section>
    <section className={panel}>
      <h3 className="font-semibold">Season · {review.season}</h3>
      <p className={note}>Only reviewed plays for named players in this season. Corrections update the next time the film opens.</p>
      <BoxScore title="Season totals" rows={[...seasonLines].map(([id,p])=>[label(id),p])}/>
    </section>
  </div>;
}
