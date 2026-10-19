import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { Pool } from "pg";
import * as schema from "./schema";
import { seedRoster } from "./seed";

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface DbHandle {
  db: Db;
  kind: "postgres" | "pglite";
  close(): Promise<void>;
}

export const MIGRATIONS_FOLDER = resolve(process.cwd(), "drizzle");

/** Hosted Postgres (Neon, Supabase, ...) from DATABASE_URL. */
export function connectPostgres(url: string): DbHandle {
  const pool = new Pool({ connectionString: url, max: 5 });
  return { db: drizzlePg(pool, { schema }), kind: "postgres", close: () => pool.end() };
}

/** Embedded Postgres for local development and tests; data in `dataDir`, or in memory when omitted. */
export async function connectPglite(dataDir?: string): Promise<DbHandle> {
  const [{ PGlite }, { drizzle }] = await Promise.all([
    import("@electric-sql/pglite"),
    import("drizzle-orm/pglite"),
  ]);
  if (dataDir) mkdirSync(dataDir, { recursive: true });
  const client = new PGlite(dataDir);
  return { db: drizzle(client, { schema }) as unknown as Db, kind: "pglite", close: () => client.close() };
}

export async function migrate(handle: DbHandle): Promise<void> {
  if (handle.kind === "pglite") {
    const { migrate } = await import("drizzle-orm/pglite/migrator");
    await migrate(handle.db as never, { migrationsFolder: MIGRATIONS_FOLDER });
  } else {
    const { migrate } = await import("drizzle-orm/node-postgres/migrator");
    await migrate(handle.db as never, { migrationsFolder: MIGRATIONS_FOLDER });
  }
}

/** Apply migrations and seed the roster. Used by `npm run db:migrate` and by the dev database on first use. */
export async function migrateAndSeed(handle: DbHandle): Promise<void> {
  await migrate(handle);
  await seedRoster(handle.db);
}
