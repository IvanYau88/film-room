import { parseArgs } from "node:util";
import { connectPglite, connectPostgres, migrateAndSeed, type DbHandle } from "../src/db/connect";
import { createRepo } from "../src/db/repo";
import { linkParamsFor, type LinkParams } from "../src/tracking/links";
import { replayNaming } from "../src/tracking/replay";

// Replay the coach's names on a film with the suggestions (src/tracking/replay.ts): clicks and wrong
// suggestions, for the current link settings and any variants given as JSON overrides.
//   npm run tracking:replay -- --film <film id> [--variant '{"elsePrior":0.2}'] ...
// Uses DATABASE_URL, or the embedded development database in .data/pglite (stop `npm run dev` first).
// Read-only: nothing is written.
const { values } = parseArgs({ options: { film: { type: "string" }, variant: { type: "string", multiple: true } } });
if (!values.film) {
  console.error("usage: npm run tracking:replay -- --film <film id> [--variant JSON]...");
  process.exit(1);
}

const url = process.env.DATABASE_URL;
const handle: DbHandle = url ? connectPostgres(url) : await connectPglite(".data/pglite");
try {
  if (!url) await migrateAndSeed(handle);
  const repo = createRepo(handle.db);
  const run = await repo.getTrackingRun(values.film);
  if (!run) throw new Error(`Film ${values.film} has no tracking`);
  const [labels, tracks] = await Promise.all([repo.listTrackLabels(run.id), repo.getTrackEnds(run.id)]);
  const hidden = new Set(run.hiddenTracks);
  const base = linkParamsFor(run.appearanceMethod, run.appearanceLinks);
  const variants: [string, LinkParams][] = [["current", base]];
  for (const v of values.variant ?? []) variants.push([v, { ...base, ...(JSON.parse(v) as Partial<LinkParams>) }]);
  console.log("variant                         named  accepted  2nd  by hand  wrong  clicks  clicks/track");
  for (const [name, params] of variants) {
    const started = Date.now();
    const r = replayNaming(tracks, labels, run.sceneCuts, run.width / run.height, params, { hidden, pick: "busiest" });
    const row = [r.named, r.accepted, r.acceptedSecond, r.byHand, r.wrong, r.clicks].map((n, i) => String(n).padStart([5, 8, 3, 7, 5, 6][i]!));
    const per = r.named ? (r.clicks / r.named).toFixed(2) : "-";
    console.log(`${name.slice(0, 30).padEnd(30)}  ${row.join("  ")}  ${per.padStart(12)}  (${((Date.now() - started) / 1000).toFixed(0)} s)`);
  }
} finally {
  await handle.close?.();
}
