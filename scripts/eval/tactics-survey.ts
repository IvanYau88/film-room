/**
 * Runs the possession and tactics measures over a film saved as files and prints what they say, with possession
 * scored against throws read from the picture by eye (README "Tactics").
 *
 *   npx tsx scripts/eval/tactics-survey.ts RESULT_DIR FIELD.json NAMING.json [OUT.json] [TRUTH.json]
 *
 * RESULT_DIR is the tracker's folder, FIELD.json is `GET .../tracking/field`, NAMING.json the naming export,
 * TRUTH.json e.g. possession-bbq.truth.json ({ flight id: "A" light or "B" dark, the team that threw it }).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { detectCuts } from "../../src/tracking/cuts";
import * as T from "../../src/tracking/tactics";
import * as U from "./tactics-unproven";
import { readFilm } from "./tactics-load";
const X = { ...T, ...U };
const [r, f, n, out, tf] = process.argv.slice(2);
const goals = JSON.parse(readFileSync("scripts/eval/goals-bbq.truth.json", "utf8")) as number[];
const d = readFilm(r!, f!, n!, goals, "B");
const { throws, holds: all, paths, teams: tm, calls } = d;
if (tf) {
  const truth = JSON.parse(readFileSync(tf, "utf8")) as Record<string, "A" | "B">;
  const cs = [...calls.values()].filter((c) => truth[c.flightId]);
  const s80 = cs.filter((c) => c.sure >= 0.8);
  console.log(`possession ${cs.filter((c) => c.team === truth[c.flightId]).length}/${cs.length}, sure ${s80.filter((c) => c.team === truth[c.flightId]).length}/${s80.length}`);
}
const sure = all.filter((h) => h.sure >= 0.8);
const sec = (hs: typeof all) => hs.reduce((s, h) => s + h.toT - h.fromT, 0);
console.log(`holds ${all.length} (${sec(all).toFixed(0)} s); sure ${sure.length} (${sec(sure).toFixed(0)} s) of ${d.frames.at(-1)!.t.toFixed(0)} s film`);
const H = sure.map((h) => ({ h, ms: X.momentsOf(h, paths, tm, d.field) })).filter((x) => x.ms.length);
const ms = H.flatMap((x) => x.ms);
const pct = (a: number, b: number) => `${((100 * a) / Math.max(1, b)).toFixed(0)}%`;
const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1]?.toFixed(1);
console.log(`holder found ${pct(ms.filter((m) => m.holder).length, ms.length)}; 6 other offence ${pct(ms.filter((m) => m.offence.length === 6).length, ms.length)}; 7 defence ${pct(ms.filter((m) => m.defence.length === 7).length, ms.length)}`);
for (const { h, ms } of H) {
  const st = X.stackOf(ms, d.field); const cl = X.clogs(ms); const al = X.leftAlone(ms);
  const sh = ms.map(X.defenceShapeAt); const cnt = (k: string) => sh.filter((s) => s === k).length;
  console.log(`${h.fromT.toFixed(1)}-${h.toT.toFixed(1)} ${h.team}>${h.attacks} ${st.kind} ${st.share.toFixed(2)} gap ${st.meanGap?.toFixed(1) ?? "-"} front ${st.front?.toFixed(0) ?? "-"} | clog ${cl.map((c) => `${c.fromT.toFixed(1)}+${(c.toT - c.fromT).toFixed(1)}`).join(",") || "-"} | alone ${al.length} | D person ${cnt("person")} cup ${cnt("cup")} umb ${cnt("umbrella")}`);
}
const g = ms.flatMap(X.guarding);
console.log(`cushion median ${med(g.map((x) => x.cushionM))} m; under ${pct(g.filter((x) => x.depth === "under").length, g.length)} deep ${pct(g.filter((x) => x.depth === "deep").length, g.length)}; force side ${pct(g.filter((x) => x.forceSide === true).length, g.filter((x) => x.forceSide !== null).length)} of ${g.filter((x) => x.forceSide !== null).length}/${g.length}`);
const cuts = detectCuts({ frames: d.frames, mappings: d.mappings, field: d.field, teams: tm });
const by: Record<string, { n: number; open: number; gain: number[]; roomy: [number, number]; tight: [number, number] }> = {};
let used = 0;
for (const c of cuts) {
  const x = H.find(({ h }) => c.startT >= h.fromT - 0.3 && c.startT <= h.toT);
  if (!x || tm.get(c.trackId) !== x.h.team) continue;
  const m = x.ms.reduce((a, b) => (Math.abs(b.t - c.startT) < Math.abs(a.t - c.startT) ? b : a));
  if (m.holder?.trackId === c.trackId) continue;
  used++;
  const k = X.cutShape(m.disc, X.turned(d.field, x.h.attacks, c.from), X.turned(d.field, x.h.attacks, c.to), d.field.width);
  const e = (by[k] ??= { n: 0, open: 0, gain: [], roomy: [0, 0], tight: [0, 0] });
  const o = (c.separationEndM ?? 0) >= 3; const rm = X.room(m, c.trackId);
  e.n++; if (o) e.open++; if (c.separationEndM !== null && c.separationStartM !== null) e.gain.push(c.separationEndM - c.separationStartM);
  if (rm !== null) { const z = rm >= 6 ? e.roomy : e.tight; z[1]++; if (o) z[0]++; }
}
console.log(`cuts ${cuts.length} in film, ${used} by the offence in sure holds`);
for (const [k, e] of Object.entries(by)) console.log(`  ${k}: ${e.n}, open 3 m+ at end ${pct(e.open, e.n)}, median change ${med(e.gain)} m; started with 6 m+ room ${e.roomy[0]}/${e.roomy[1]}, less ${e.tight[0]}/${e.tight[1]}`);
const rank: number[] = [];
let missed = 0;
for (const { h, ms } of H) {
  const t = throws.find((x) => x.startT === h.toT); if (!t) continue;
  const m = ms.at(-1)!; const recId = t.receiverBy[h.team];
  const op = X.options(m); const k = op.findIndex((o) => o.trackId === recId); if (k < 0) { missed++; continue; }
  rank.push(k + 1);
}
console.log(`receiver's openness rank at release: ${[1, 2, 3, 4, 5, 6].map((r) => `${r}:${rank.filter((x) => x === r).length}`).join(" ")} (chance top-2 ${pct(2, 6)}, got ${pct(rank.filter((r) => r <= 2).length, rank.length)}); receiver not seen ${missed}`);
if (out) writeFileSync(out, JSON.stringify(H.map(({ h, ms }) => ({ h, stack: X.stackOf(ms, d.field), clogs: X.clogs(ms), alone: X.leftAlone(ms), shapes: ms.map(X.defenceShapeAt), ms }))));
