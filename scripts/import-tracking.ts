import { parseArgs } from "node:util";
import { connectPglite, connectPostgres, migrateAndSeed, type DbHandle } from "../src/db/connect";
import { createRepo } from "../src/db/repo";
import { directorySource, prepareRun } from "../src/tracking/import";

// Import a finished tracker job's folder (header.json + chunks/) into a film:
//   npm run tracking:import -- --film <film id> <job folder>
// Uses DATABASE_URL, or the embedded development database in .data/pglite (stop `npm run dev` first:
// the embedded database allows one process at a time).
const { values, positionals } = parseArgs({
  options: { film: { type: "string" }, offset: { type: "string" } },
  allowPositionals: true,
});
const dir = positionals[0];
if (!values.film || !dir) {
  console.error("usage: npm run tracking:import -- --film <film id> [--offset <seconds>] <job folder>");
  process.exit(1);
}

const url = process.env.DATABASE_URL;
const handle: DbHandle = url ? connectPostgres(url) : await connectPglite(".data/pglite");
try {
  await migrateAndSeed(handle);
  const repo = createRepo(handle.db);
  const film = await repo.getFilm(values.film);
  if (!film) throw new Error(`No film ${values.film}`);
  const run = await prepareRun(directorySource(dir));
  if (values.offset !== undefined) run.youtubeOffsetSec = Number(values.offset);
  const saved = await repo.saveTrackingRun(film.id, run);
  console.log(
    `Imported ${saved.jobId} into "${film.title}": ${saved.trackCount} tracks, ${run.chunks.length} chunks, offset ${saved.youtubeOffsetSec}s.`,
  );
} finally {
  await handle.close();
}
