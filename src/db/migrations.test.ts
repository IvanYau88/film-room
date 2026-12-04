import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MIGRATIONS_FOLDER } from "./connect";

/**
 * A deploy runs the migrations (`vercel-build`) before the new code is built, and the old code keeps serving
 * until the new build is live, or for good if the build fails. So a migration must not take away anything the
 * running code uses: no dropped or renamed tables, columns or types, and no changed column types. Add the new
 * thing first, ship code that stops using the old one, then drop it in a later migration (README "Database
 * changes"). A migration that has been checked for that carries `-- reviewed: destructive` and the reason.
 */
const DESTRUCTIVE = [
  /\bDROP\s+(TABLE|COLUMN|TYPE|SCHEMA)\b/i,
  /\bRENAME\s+(TO|COLUMN|CONSTRAINT)\b/i,
  /\bALTER\s+COLUMN\s+"?\w+"?\s+(SET\s+DATA\s+)?TYPE\b/i,
];
const REVIEWED = /--\s*reviewed:\s*destructive\b/i;
/** Shipped before this check, each in a deploy whose code no longer used what it dropped. */
const SHIPPED = new Set(["0008_accounts.sql"]);

describe("migrations", () => {
  const files = readdirSync(MIGRATIONS_FOLDER).filter((f) => f.endsWith(".sql"));

  it("are found", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files)("%s takes nothing away from the code still running during a deploy", (file) => {
    const sql = readFileSync(join(MIGRATIONS_FOLDER, file), "utf8");
    if (SHIPPED.has(file) || REVIEWED.test(sql)) return;
    const hit = DESTRUCTIVE.map((re) => re.exec(sql)?.[0]).find(Boolean);
    expect(
      hit,
      `${file}: "${hit}" breaks the running site while a deploy is under way. Split it (add, move the code over, drop later), or mark it "-- reviewed: destructive <why>".`,
    ).toBeUndefined();
  });
});
