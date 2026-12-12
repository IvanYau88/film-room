import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

// Puts a result's looks (after `tracker reid --model`) into a naming export, so the naming check scores a
// retrained look model on a film without uploading the run: each track's look, first and last look, and the
// model's method and link numbers, as the app would read them on import (`prepareRun`).
//   npx tsx scripts/naming-looks.ts --naming naming-1111.json --header run1111-looks/header.json -o naming-1111-new.json
const { values } = parseArgs({ options: { naming: { type: "string" }, header: { type: "string" }, o: { type: "string" } } });
if (!values.naming || !values.header || !values.o) {
  console.error("usage: npx tsx scripts/naming-looks.ts --naming EXPORT.json --header RESULT/header.json -o OUT.json");
  process.exit(1);
}
type Look = { vector: number[]; first?: number[] | null; last?: number[] | null } | null;
const header = JSON.parse(readFileSync(values.header, "utf8")) as {
  pipeline: { appearance?: { method: string; links?: unknown } };
  tracks: { track_id: number; appearance?: Look }[];
};
const naming = JSON.parse(readFileSync(values.naming, "utf8")) as { tracks: Record<string, unknown>[]; appearanceMethod?: string | null; appearanceLinks?: unknown };
const looks = new Map(header.tracks.map((t) => [t.track_id, t.appearance ?? null]));
let changed = 0;
for (const t of naming.tracks) {
  const look = looks.get(t.trackId as number);
  delete t.look;
  delete t.firstLook;
  delete t.lastLook;
  if (!look) continue;
  t.look = look.vector;
  if (look.first) t.firstLook = look.first;
  if (look.last) t.lastLook = look.last;
  changed++;
}
naming.appearanceMethod = header.pipeline.appearance?.method ?? null;
naming.appearanceLinks = header.pipeline.appearance?.links ?? null;
writeFileSync(values.o, JSON.stringify(naming));
console.log(`${changed} of ${naming.tracks.length} tracks have the new looks (${naming.appearanceMethod})`);
