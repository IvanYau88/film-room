import type { Line } from "@/tracking/analytics";
import { Button } from "./ui/button";

export const fixed=(n:number|null) => n===null ? "—" : String(Math.round(n*10)/10);
const pct=(n:number,d:number) => d ? fixed(100*n/d)+"%" : "—";

function stats(name:string,p:Line,team:boolean) {
  return {
    [team?"Team":"Player"]:name, G:p.goals, A:p.assists, D:p.ds, "Cmp / Att":p.completed+" / "+p.attempts,
    "Pass %":pct(p.completed,p.attempts), TO:p.turnovers, Drops:p.drops,
    "Net yd":fixed(p.mapped?p.net:null), "Mapped":p.mapped, "Forward yd":fixed(p.mapped?p.positive:null),
    "Back yd":fixed(p.mapped?p.negative:null), "Across yd":fixed(p.across?p.lateral:null),
    "Distance yd":fixed(p.distances?p.distance:null), "Rec yd":fixed(p.receptions?p.receiving:null),
    Catches:p.catches, Targets:p.targets, Touches:p.touches, "Mean hold s":fixed(p.holdsTimed?p.hold/p.holdsTimed:null),
    "Mean count":fixed(p.stallsSeen?p.stallSum/p.stallsSeen:null), Stalls:p.stalls,
    "2nd assists":p.hockey, Blocks:p.blocks, INT:p.interceptions, Callahans:p.callahans, "Forced TO":p.forced,
    Throwaways:p.away, Out:p.out,
    ...(team ? {Possessions:p.possessions, Holds:p.holds, Breaks:p.breaks,
      "Hold %":pct(p.holds,p.offensivePoints),"Break %":pct(p.breaks,p.defensivePoints),
      "Goals / poss.":pct(p.goals,p.possessions)} : {"+/−":p.goals+p.assists+p.ds-p.turnovers}),
  };
}

type Cell=number|string;
export function exportRows(file:string,rows:Record<string,Cell>[]) {
  const escape=(v:Cell)=>{
    const safe=typeof v==="string" && /^\s*[+@=\-]/.test(v) && !Number.isFinite(Number(v)) ? "'"+v : v;
    return '"'+String(safe).replaceAll('"','""')+'"';
  };
  const lines=[Object.keys(rows[0]!),...rows.map(row=>Object.values(row))];
  const url=URL.createObjectURL(new Blob(["\uFEFF"+lines.map(row=>row.map(escape).join(",")).join("\r\n")],{type:"text/csv;charset=utf-8"}));
  const a=document.createElement("a");
  a.href=url;
  a.download=file+".csv";
  a.click();
  URL.revokeObjectURL(url);
}

export function Table({title,rows}:{title:string;rows:Record<string,Cell>[]}) {
  if (!rows.length) return null;
  return <div className="min-w-0 space-y-1">
    <div className="flex items-center justify-between gap-2">
      <h3 className="font-medium">{title}</h3>
      <Button variant="ghost" size="sm" onClick={()=>exportRows(title,rows)}>Export CSV</Button>
    </div>
    <div className="max-h-72 overflow-auto rounded-lg border">
      <table aria-label={title} className="tnum w-full whitespace-nowrap text-right text-xs">
        <thead className="sticky top-0 z-10 bg-muted text-muted-foreground">
          <tr>{Object.keys(rows[0]!).map(k=><th key={k} className="bg-muted px-2 py-2 font-medium first:sticky first:left-0 first:text-left">{k}</th>)}</tr>
        </thead>
        <tbody>{rows.map((row,i)=><tr className="border-t" key={i}>
          {Object.entries(row).map(([k,v])=><td key={k} className="px-2 py-2 first:sticky first:left-0 first:bg-card first:text-left first:font-medium">{v}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
  </div>;
}

export function BoxScore({title,rows,team=false}:{title:string;rows:[string,Line][];team?:boolean}) {
  return <Table title={title} rows={rows.map(([n,p])=>stats(n,p,team))}/>;
}
