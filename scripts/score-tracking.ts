import { parseArgs } from "node:util";
import { connectPglite, connectPostgres, migrateAndSeed, type DbHandle } from "../src/db/connect";
import { createRepo } from "../src/db/repo";
import { scoreTracking } from "../src/tracking/score";

// Score a film's tracking against the coach's names (src/tracking/score.ts):
//   npm run tracking:score -- --film <film id>
// Uses DATABASE_URL, or the embedded development database in .data/pglite (stop `npm run dev` first).
const { values } = parseArgs({ options: { film: { type: "string" }, json: { type: "boolean" } } });
if (!values.film) {
  console.error("usage: npm run tracking:score -- --film <film id> [--json]");
  process.exit(1);
}

const url = process.env.DATABASE_URL;
const handle: DbHandle = url ? connectPostgres(url) : await connectPglite(".data/pglite");
try {
  await migrateAndSeed(handle);
  const repo = createRepo(handle.db);
  const run = await repo.getTrackingRun(values.film);
  if (!run) throw new Error(`Film ${values.film} has no tracking`);
  const [labels, ends, roster] = await Promise.all([repo.listTrackLabels(run.id), repo.getTrackEnds(run.id), repo.listPlayers()]);
  const names = new Map(roster.map((p) => [p.id, p.name]));
  const score = scoreTracking(labels, ends, new Set(run.hiddenTracks));
  if (values.json) {
    console.log(JSON.stringify(score, null, 2));
  } else if (!score.players.length) {
    console.log("No players named on this film yet: name them in the app first (the names are the ground truth).");
  } else {
    const pct = (x: number | null) => (x === null ? "-" : `${Math.round(x * 100)}%`);
    console.log(`Named players: ${score.players.length}`);
    console.log(`Breaks: ${score.breaksPerPlayerMinute?.toFixed(1) ?? "-"} per player per minute; coverage ${pct(score.coverage)}`);
    console.log(`Identity swaps (one track, two names): ${score.swaps.length}`);
    for (const s of score.swaps) console.log(`  track ${s.trackId}: ${s.playerIds.map((id) => names.get(id) ?? id).join(" / ")}`);
    console.log("Player              tracks  breaks  named s  span s  coverage");
    for (const p of score.players) {
      const name = (names.get(p.playerId) ?? p.playerId).slice(0, 18).padEnd(18);
      console.log(
        `${name}  ${String(p.tracks).padStart(6)}  ${String(p.breaks).padStart(6)}  ${p.namedSec.toFixed(0).padStart(7)}  ${p.spanSec.toFixed(0).padStart(6)}  ${pct(p.coverage).padStart(8)}`,
      );
    }
  }
} finally {
  await handle.close?.();
}
