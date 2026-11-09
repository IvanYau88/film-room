import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectPglite, migrate, type DbHandle } from "@/db/connect";
import { createRepo, type Repo } from "@/db/repo";
import { allowCodeCheck, allowCodeRequest, codeCheckPassed, LIMITS } from "./rate-limit";

let handle: DbHandle;
let repo: Repo;

beforeAll(async () => {
  handle = await connectPglite();
  await migrate(handle);
  repo = createRepo(handle.db);
}, 60_000);

afterAll(async () => {
  await handle.close();
});

describe("rate limit counters", () => {
  it("count hits in a window, take one back, and start over after the window", async () => {
    const t0 = new Date("2026-11-09T10:00:00Z");
    expect(await repo.rateLimitHit("k", 60, t0)).toBe(1);
    expect(await repo.rateLimitHit("k", 60, new Date(t0.getTime() + 30_000))).toBe(2);
    await repo.rateLimitRefund("k");
    expect(await repo.rateLimitHit("k", 60, new Date(t0.getTime() + 40_000))).toBe(2);
    expect(await repo.rateLimitHit("k", 60, new Date(t0.getTime() + 61_000))).toBe(1);
    await repo.rateLimitReset("k");
    expect(await repo.rateLimitHit("k", 60, new Date(t0.getTime() + 62_000))).toBe(1);
    await repo.rateLimitReset("k");
  });
});

describe("sign-in throttles", () => {
  it("cap codes per email", async () => {
    for (let i = 0; i < LIMITS.codePerEmail.max; i++) expect(await allowCodeRequest(repo, "a@example.com", `10.0.0.${i}`)).toBe(true);
    expect(await allowCodeRequest(repo, "a@example.com", "10.0.1.1")).toBe(false);
    expect(await allowCodeRequest(repo, "b@example.com", "10.0.1.1")).toBe(true);
  });

  it("let a whole team ask for codes from one network, within reason", async () => {
    for (let i = 0; i < 30; i++) expect(await allowCodeRequest(repo, `p${i}@example.com`, "198.51.100.7")).toBe(true);
  });

  it("block checking codes after too many wrong ones for an email, until a right one clears it", async () => {
    for (let i = 0; i < LIMITS.wrongCodePerEmail.max; i++) expect(await allowCodeCheck(repo, "c@example.com", `10.1.0.${i}`)).toBe(true);
    expect(await allowCodeCheck(repo, "c@example.com", "10.1.9.9")).toBe(false);
    await codeCheckPassed(repo, "c@example.com", "10.1.9.9");
    expect(await allowCodeCheck(repo, "c@example.com", "10.1.9.9")).toBe(true);
  });

  it("let no more concurrent code checks through than the cap", async () => {
    const results = await Promise.all(
      Array.from({ length: 4 * LIMITS.wrongCodePerEmail.max }, (_, i) => allowCodeCheck(repo, "burst@example.com", `10.2.0.${i}`)),
    );
    expect(results.filter(Boolean)).toHaveLength(LIMITS.wrongCodePerEmail.max);
  });

  it("block an IP that tries wrong codes across many emails", async () => {
    for (let i = 0; i < LIMITS.wrongCodePerIp.max; i++) expect(await allowCodeCheck(repo, `d${i}@example.com`, "192.0.2.1")).toBe(true);
    expect(await allowCodeCheck(repo, "fresh@example.com", "192.0.2.1")).toBe(false);
    expect(await allowCodeCheck(repo, "fresh@example.com", "192.0.2.2")).toBe(true);
  });

  it("let a whole team sign in with right codes from one network", async () => {
    for (let i = 0; i < 2 * LIMITS.wrongCodePerIp.max; i++) {
      expect(await allowCodeCheck(repo, `team${i}@example.com`, "198.51.100.9")).toBe(true);
      await codeCheckPassed(repo, `team${i}@example.com`, "198.51.100.9");
    }
  });
});
