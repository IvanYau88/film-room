import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { Pool, type PoolConfig } from "pg";
import * as schema from "./schema";
import { seedRoster } from "./seed";

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface DbHandle {
  db: Db;
  kind: "postgres" | "pglite";
  close(): Promise<void>;
}

export const MIGRATIONS_FOLDER = resolve(process.cwd(), "drizzle");

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** Connection-string options that would override the `ssl` setting chosen below. */
const SSL_PARAMS = ["sslmode", "ssl", "sslcert", "sslkey", "sslrootcert", "sslnegotiation", "uselibpqcompat"];

/**
 * Pool settings for a hosted Postgres such as Supabase.
 *
 * - SSL is on for every host except localhost. Supabase's poolers present a certificate signed by
 *   Supabase's own CA, which Node does not trust, so the connection is encrypted but the certificate is
 *   only verified when `DATABASE_CA_CERT` (the PEM from the Supabase dashboard) or `sslmode=verify-full`
 *   is given. `sslmode=disable` turns SSL off.
 * - Connection-string SSL parameters are stripped because `pg` lets them override the options set here.
 * - Queries are never named, so no prepared statement outlives a transaction. That is what Supabase's
 *   transaction pooler (port 6543) requires; keep it so: do not call `.prepare()` in the repo layer.
 */
export function poolConfigFor(url: string, env: Record<string, string | undefined> = process.env): PoolConfig {
  const base: PoolConfig = { max: 5, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 10_000 };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    // Not a URL `pg` could parse differently either; let it report the problem on connect.
    return { ...base, connectionString: url };
  }
  const sslmode = parsed.searchParams.get("sslmode");
  for (const key of SSL_PARAMS) parsed.searchParams.delete(key);

  const ca = env.DATABASE_CA_CERT?.replace(/\\n/g, "\n").trim() || undefined;
  const verify = Boolean(ca) || sslmode === "verify-full" || sslmode === "verify-ca";
  const local = LOCAL_HOSTS.has(parsed.hostname);
  const ssl: PoolConfig["ssl"] = sslmode === "disable" || (local && !sslmode) ? false : { rejectUnauthorized: verify, ca };
  return { ...base, connectionString: parsed.toString(), ssl };
}

/**
 * A warning when `url` is a non-local host reached over TLS without verifying its certificate, else undefined.
 * Setting `DATABASE_CA_CERT` (or `sslmode=verify-full`) is the fix.
 */
export function unverifiedTlsWarning(url: string, env: Record<string, string | undefined> = process.env): string | undefined {
  const ssl = poolConfigFor(url, env).ssl;
  if (!ssl || typeof ssl !== "object" || ssl.rejectUnauthorized !== false) return undefined;
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return undefined;
  }
  if (LOCAL_HOSTS.has(host)) return undefined;
  return `Postgres connection to ${host} is encrypted but its certificate is not verified. Set DATABASE_CA_CERT to the Supabase CA certificate to verify it.`;
}

let warnedUnverified = false;

/** Hosted Postgres (Supabase, ...) from DATABASE_URL; see `poolConfigFor`. */
export function connectPostgres(url: string): DbHandle {
  const warning = unverifiedTlsWarning(url);
  if (warning && !warnedUnverified) {
    warnedUnverified = true;
    console.warn(`[film-room] ${warning}`);
  }
  const pool = new Pool(poolConfigFor(url));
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
