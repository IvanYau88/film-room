import type { AppearanceLinks } from "../src/tracking/schema";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import type { TrackEnds, TrackLabel } from "../src/tracking/labels";
import { linkParamsFor } from "../src/tracking/links";
import { replayNaming, type ReplayOptions } from "../src/tracking/replay";
import { DEFAULT_SOLVER, type SolverParams } from "../src/tracking/solver";

// Replay the coach's names from naming exports (GET /api/films/<id>/tracking/naming-export), with no database:
// the link model alone, and with "Name everyone here" sets (`solver.ts`) at a few thresholds.
//   npx tsx scripts/replay-export.ts [--solver '{"teamAgree":0.7}'] EXPORT.json...
const { values, positionals } = parseArgs({
  options: { solver: { type: "string", multiple: true }, pick: { type: "string" } },
  allowPositionals: true,
});
if (positionals.length === 0) {
  console.error("usage: npx tsx scripts/replay-export.ts [--solver JSON]... [--pick busiest] EXPORT.json...");
  process.exit(1);
}
const solvers: [string, SolverParams][] = [["solver", DEFAULT_SOLVER]];
for (const s of values.solver ?? []) solvers.push([s, { ...DEFAULT_SOLVER, ...(JSON.parse(s) as Partial<SolverParams>) }]);

const variants: [string, Partial<ReplayOptions>][] = [["links only", {}]];
for (const m of [-2, -1, 0]) variants.push([`sets, odds > e^${m}`, { moment: { minLogOdds: m } }]);
for (const [name, solver] of solvers.slice(1)) variants.push([`sets e^-1, ${name}`, { moment: { minLogOdds: -1 }, solver }]);

const totals = new Map<string, { named: number; clicks: number; wrong: number; accepted: number; sets: number; setRight: number }>();
for (const file of positionals) {
  const doc = JSON.parse(readFileSync(file, "utf8")) as {
    tracks: TrackEnds[];
    labels: TrackLabel[];
    sceneCuts: number[];
    hidden: number[];
    width: number;
    height: number;
    appearanceMethod?: string | null;
  appearanceLinks?: AppearanceLinks | null;
  };
  const params = linkParamsFor(doc.appearanceMethod, doc.appearanceLinks);
  console.log(`\n${file}`);
  console.log("variant                                   named  accepted  by hand  wrong  clicks  clicks/track");
  for (const [name, opts] of variants) {
    const started = Date.now();
    const r = replayNaming(doc.tracks, doc.labels, doc.sceneCuts, doc.width / doc.height, params, {
      hidden: new Set(doc.hidden),
      pick: (values.pick as ReplayOptions["pick"]) ?? "busiest",
      ...opts,
    });
    const t = totals.get(name) ?? { named: 0, clicks: 0, wrong: 0, accepted: 0, sets: 0, setRight: 0 };
    totals.set(name, {
      named: t.named + r.named,
      clicks: t.clicks + r.clicks,
      wrong: t.wrong + r.wrong,
      accepted: t.accepted + r.accepted,
      sets: t.sets + (r.momentSets ?? 0),
      setRight: t.setRight + (r.momentRight ?? 0),
    });
    const cells = [r.named, r.accepted, r.byHand, r.wrong, r.clicks].map((n, i) => String(n).padStart([5, 8, 7, 5, 6][i]!));
    console.log(`${name.slice(0, 40).padEnd(40)}  ${cells.join("  ")}  ${(r.clicks / Math.max(1, r.named)).toFixed(2).padStart(12)}  (${((Date.now() - started) / 1000).toFixed(0)} s)`);
  }
}
console.log("\nAll films");
for (const [name, t] of totals) {
  console.log(`${name.slice(0, 40).padEnd(40)}  named ${t.named}  accepted ${t.accepted}  wrong ${t.wrong}  clicks ${t.clicks}  clicks/track ${(t.clicks / Math.max(1, t.named)).toFixed(2)}${t.sets ? `  sets ${t.sets} (${t.setRight} right)` : ""}`);
}
