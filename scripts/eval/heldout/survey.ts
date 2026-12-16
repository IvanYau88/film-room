/**
 * The held-out game: what the frozen possession and tactics rules say, one line a throw and one a hold, to compare
 * with labels written from the film before this ran. No goals are given and no shirt is known to be ours.
 *
 *   npx tsx scripts/eval/heldout/survey.ts RESULT_DIR FIELD.json NAMING.json
 */
import { SURE_ENOUGH } from "../../../src/tracking/tactics-read";
import { clogs, momentsOf, options, stackOf } from "../../../src/tracking/tactics";
import { readFilm } from "../tactics-load";

const [r, f, n] = process.argv.slice(2);
const d = readFilm(r!, f!, n!);
const pct = (a: number, b: number) => `${((100 * a) / Math.max(1, b)).toFixed(0)}%`;
console.log(`T mapped ${pct(d.mappings.filter(Boolean).length, d.mappings.length)} of ${d.mappings.length} frames; carry longest ${Math.max(0, ...d.mappings.map((m) => m?.carrySec ?? 0)).toFixed(0)} s`);
for (const t of d.throws) {
  const c = d.calls.get(t.flightId);
  console.log(`P ${t.flightId} ${t.startT.toFixed(1)} ${c ? `${c.team} ${c.sure.toFixed(2)}` : "-"}`);
}
let all = 0, holder = 0, six = 0, seven = 0;
for (const h of d.holds) {
  const ms = momentsOf(h, d.paths, d.teams, d.field);
  const last = ms.at(-1);
  if (!last) { console.log(`H ${h.flightId} ${h.fromT.toFixed(1)}-${h.toT.toFixed(1)} ${h.team} ${h.sure.toFixed(2)} no moments`); continue; }
  const st = stackOf(ms, d.field);
  if (h.sure >= SURE_ENOUGH) {
    all += ms.length;
    holder += ms.filter((m) => m.holder).length;
    six += ms.filter((m) => m.offence.length === 6).length;
    seven += ms.filter((m) => m.defence.length === 7).length;
  }
  const to = d.throws.find((t) => t.flightId === h.flightId)?.receiverBy[h.team] ?? null;
  const rank = last.holder && last.defence.length >= 6 ? options(last).findIndex((o) => o.trackId === to) + 1 : 0;
  console.log(`H ${h.flightId} ${h.fromT.toFixed(1)}-${h.toT.toFixed(1)} ${h.team}>${h.attacks} ${h.sure.toFixed(2)} ${st.kind} ${st.share.toFixed(2)} lanes ${clogs(ms).map((c) => `${c.fromT.toFixed(1)}+${(c.toT - c.fromT).toFixed(1)}`).join(",") || "-"} rank ${rank || "-"} disc ${last.disc.map((v) => v.toFixed(0)).join(",")}`);
}
console.log(`T in sure holds: holder found ${pct(holder, all)}, 6 others ${pct(six, all)}, 7 defenders ${pct(seven, all)}`);
