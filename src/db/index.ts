import { connectPglite, connectPostgres, migrateAndSeed, type DbHandle } from "./connect";
import { createRepo, type Repo } from "./repo";

const globalForDb = globalThis as unknown as { __filmRoomRepo?: Promise<Repo> };

async function open(): Promise<Repo> {
  const url = process.env.DATABASE_URL;
  if (url) return createRepo(connectPostgres(url).db);

  if (process.env.NODE_ENV === "production") {
    throw new Error("DATABASE_URL is not set. Point it at your Supabase pooled connection string.");
  }
  // Local development without a database: embedded Postgres in .data/pglite (the end-to-end run points
  // PGLITE_DIR at its own seeded copy, so it never touches a developer's data).
  const handle: DbHandle = await connectPglite(process.env.PGLITE_DIR || ".data/pglite");
  await migrateAndSeed(handle);
  return createRepo(handle.db);
}

/** One shared repository per server process (survives dev hot reloads). */
export function getRepo(): Promise<Repo> {
  globalForDb.__filmRoomRepo ??= open().catch((error) => {
    // Do not cache a failed connection; the next request retries.
    globalForDb.__filmRoomRepo = undefined;
    throw error;
  });
  return globalForDb.__filmRoomRepo;
}
