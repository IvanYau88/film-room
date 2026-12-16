import { useState } from "react";
import type { Player } from "@/lib/types";
import { outcomes, savedPlay, type Play, type Outcome } from "@/tracking/analytics";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

export const selectClass="w-full min-w-0 rounded-md border bg-card px-2 py-2 text-sm";

export function PlayEditor({initial,roster,codes,busy,onSave,onCancel,onReset}:{
  initial:Play;roster:Player[];codes:string[];busy:boolean;
  onSave:(play:Play)=>void;onCancel:()=>void;onReset? :()=>void;
}) {
  const [e,set]=useState(initial);
  const [error,setError]=useState("");
  const pick=(field:"from"|"to"|"defender",label:string)=><label>{label}
    <select className={selectClass} value={e[field]??""} onChange={ev=>set({...e,[field]:ev.target.value||null})}>
      <option value="">Unknown</option>
      {roster.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
      {codes.map(code=><option key={code}>{code}</option>)}
    </select></label>;
  const submit=(next:Play)=>{
    try {onSave(savedPlay(next));}
    catch {setError("Check the times, team and players. A drop needs a target and a D needs a defender.");}
  };
  const defense=["block","interception","callahan"].includes(e.kind);
  const caught=e.kind==="goal" || e.kind==="complete";
  return <form className="space-y-3 rounded-lg border bg-card p-3 text-xs" onSubmit={ev=>{
    ev.preventDefault();
    submit({...e,defender:defense?e.defender:null,to:["stall","pickup","pull"].includes(e.kind)?null:e.to,
      gain:caught?e.gain:null,lateral:caught?e.lateral:null});
  }}>
    <div className="grid grid-cols-2 gap-2">
      <label>Throwing team<select required className={selectClass} value={e.team??""} onChange={ev=>set({...e,team:ev.target.value as Play["team"]})}>
        <option value="" disabled>Choose team</option><option value="A">Light</option><option value="B">Dark</option>
      </select></label>
      <label>Outcome<select aria-label="Outcome" className={selectClass} value={e.kind} onChange={ev=>set({...e,kind:ev.target.value as Outcome})}>
        {Object.entries(outcomes).filter(([k])=>k!=="ignore").map(([k,v])=><option key={k} value={k}>{v}</option>)}
      </select></label>
      {pick("from",e.kind==="pickup"?"Handler":"Thrower")}
      {!["stall","pickup","pull"].includes(e.kind) && pick("to","Target")}
      {defense && pick("defender","Defender")}
      <label>Release (s)<Input type="number" min={0} step="any" required value={e.start} onChange={ev=>set({...e,start:Number(ev.target.value)})}/></label>
      <label>Outcome (s)<Input type="number" min={e.start} step="any" required value={e.end} onChange={ev=>set({...e,end:Number(ev.target.value)})}/></label>
      <label>Attacking end<select className={selectClass} value={e.attack} onChange={ev=>set({...e,attack:ev.target.value as Play["attack"]})}>
        <option value="unknown">Use game setting</option><option value="A">Left end on the Map</option><option value="B">Right end on the Map</option>
      </select></label>
      <label>Stall count<Input type="number" min={0} max={10} value={e.stallCount??""} onChange={ev=>set({...e,stallCount:ev.target.value===""?null:Number(ev.target.value)})}/></label>
      {caught && (["gain","lateral"] as const).map(k=><label key={k}>{k==="gain"?"Yards gained":"Yards across"}
        <Input type="number" step="any" value={e[k]??""} placeholder="Auto if mapped" onChange={ev=>set({...e,[k]:ev.target.value===""?null:Number(ev.target.value)})}/>
      </label>)}
    </div>
    <p className="text-muted-foreground">Set an attacking end to change direction from this play onward. Enter yards only to override the field estimate.</p>
    {error && <p role="alert">{error}</p>}
    <div className="flex flex-wrap gap-2">
      <Button size="sm" type="submit" disabled={busy}>Save play</Button>
      {!e.key.startsWith("manual:") && <Button size="sm" variant="outline" type="button" disabled={busy} onClick={()=>submit({...e,kind:"ignore"})}>Not a play</Button>}
      {onReset && <Button size="sm" variant="outline" type="button" disabled={busy} onClick={onReset}>{e.key.startsWith("manual:")?"Remove":"Undo review"}</Button>}
      <Button size="sm" type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
    </div>
  </form>;
}
