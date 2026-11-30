import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import type { TrackEnds, TrackLabel } from "../src/tracking/labels";
import { linkParamsFor, type LinkParams } from "../src/tracking/links";
import { replayNaming, type ReplayPick } from "../src/tracking/replay";

// Replay the names in a naming export (GET /api/films/<id>/tracking/naming-export) with no database:
//   npx tsx scripts/replay-file.ts export.json [--pick busiest] [--variant JSON]...
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { variant: { type: "string", multiple: true }, pick: { type: "string" }, "from-shot": { type: "string" }, cascade: { type: "string" }, lineup: { type: "string" } },
});
const file = positionals[0];
if (!file) {
  console.error("usage: npx tsx scripts/replay-file.ts EXPORT.json [--pick busiest|reach|longest] [--variant JSON]...");
  process.exit(1);
}
const doc = JSON.parse(readFileSync(file, "utf8")) as {
  width: number;
  height: number;
  sceneCuts: number[];
  hidden: number[];
  tracks: TrackEnds[];
  labels: TrackLabel[];
  appearanceMethod?: string | null;
};
const base = linkParamsFor(doc.appearanceMethod);
const pick = (values.pick ?? "busiest") as ReplayPick;
const variants: [string, LinkParams][] = [["current", base]];
for (const v of values.variant ?? []) variants.push([v, { ...base, ...(JSON.parse(v) as Partial<LinkParams>) }]);
for (const [name, params] of variants) {
  const started = Date.now();
  const r = replayNaming(doc.tracks, doc.labels, doc.sceneCuts, doc.width / doc.height, params, { hidden: new Set(doc.hidden), pick, fromShot: Number(values["from-shot"] ?? 0), cascade: values.cascade ? (JSON.parse(values.cascade) as { minLog: number; minMargin: number }) : undefined, lineup: values.lineup ? (JSON.parse(values.lineup) as { minNamed: number; penalty: number }) : undefined });
  console.log(name, `${((Date.now() - started) / 1000).toFixed(1)} s`, JSON.stringify(r));
}
