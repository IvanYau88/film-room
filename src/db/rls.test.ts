import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import * as schema from "./schema";

const tables = Object.values(schema as Record<string, unknown>).filter((value): value is PgTable => is(value, PgTable));

describe("row level security", () => {
  it("finds the tables", () => {
    expect(tables.length).toBeGreaterThan(10);
  });

  it("is on for every table, since Supabase exposes the public schema through its Data API", () => {
    const off = tables.map((t) => getTableConfig(t)).filter((c) => !c.enableRLS).map((c) => c.name);
    expect(off, "add .enableRLS() to these tables in src/db/schema.ts").toEqual([]);
  });
});
