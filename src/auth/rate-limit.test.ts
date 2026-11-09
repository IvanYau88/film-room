import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectPglite, migrate, type DbHandle } from "@/db/connect";
import { createRepo, type Repo } from "@/db/repo";
import { allowCodeRequest, limitedCodeCheck, LIMITS } from "./rate-limit";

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

  const wrong = async () => false;
  const right = async () => true;

  it("block checking codes after too many wrong ones for an email, until a right one clears it", async () => {
    for (let i = 0; i < LIMITS.wrongCodePerEmail.max; i++) expect(await limitedCodeCheck(repo, "c@example.com", `10.1.0.${i}`, wrong)).toBe("wrong");
    let asked = false;
    const spy = async () => (asked = true);
    expect(await limitedCodeCheck(repo, "c@example.com", "10.1.9.9", spy)).toBe("blocked");
    expect(asked).toBe(false);
    await repo.rateLimitReset("wrong-code:email:c@example.com");
    expect(await limitedCodeCheck(repo, "c@example.com", "10.1.9.9", right)).toBe("right");
    for (let i = 0; i < LIMITS.wrongCodePerEmail.max; i++) expect(await limitedCodeCheck(repo, "c@example.com", "10.1.9.9", wrong)).toBe("wrong");
  });

  it("let no more concurrent code checks through than the cap", async () => {
    let asked = 0;
    const slowWrong = async () => {
      asked++;
      await new Promise((r) => setTimeout(r, 5));
      return false;
    };
    const results = await Promise.all(
      Array.from({ length: 4 * LIMITS.wrongCodePerEmail.max }, (_, i) => limitedCodeCheck(repo, "burst@example.com", `10.2.0.${i}`, slowWrong)),
    );
    expect(asked).toBe(LIMITS.wrongCodePerEmail.max);
    expect(results.filter((r) => r === "wrong")).toHaveLength(LIMITS.wrongCodePerEmail.max);
  });

  it("do not count a check that got no answer", async () => {
    const down = async (): Promise<boolean> => {
      throw new Error("Supabase is down");
    };
    for (let i = 0; i < 3 * LIMITS.wrongCodePerEmail.max; i++) {
      await expect(limitedCodeCheck(repo, "outage@example.com", "10.3.0.1", down)).rejects.toThrow("Supabase is down");
    }
    for (let i = 0; i < LIMITS.wrongCodePerEmail.max; i++) expect(await limitedCodeCheck(repo, "outage@example.com", "10.3.0.1", wrong)).toBe("wrong");
    expect(await limitedCodeCheck(repo, "outage@example.com", "10.3.0.1", right)).toBe("blocked");
  });

  it("do not count refused checks, so one locked-out email cannot lock out its network", async () => {
    const ip = "198.51.100.20";
    for (let i = 0; i < LIMITS.wrongCodePerEmail.max; i++) expect(await limitedCodeCheck(repo, "locked@example.com", ip, wrong)).toBe("wrong");
    for (let i = 0; i < 4 * LIMITS.wrongCodePerIp.max; i++) expect(await limitedCodeCheck(repo, "locked@example.com", ip, right)).toBe("blocked");
    expect(await limitedCodeCheck(repo, "teammate@example.com", ip, right)).toBe("right");

    const busyIp = "198.51.100.21";
    for (let i = 0; i < LIMITS.wrongCodePerIp.max; i++) expect(await limitedCodeCheck(repo, `e${i}@example.com`, busyIp, wrong)).toBe("wrong");
    for (let i = 0; i < 4 * LIMITS.wrongCodePerEmail.max; i++) expect(await limitedCodeCheck(repo, "roamer@example.com", busyIp, right)).toBe("blocked");
    expect(await limitedCodeCheck(repo, "roamer@example.com", "198.51.100.22", right)).toBe("right");
  });

  it("block an IP that tries wrong codes across many emails", async () => {
    for (let i = 0; i < LIMITS.wrongCodePerIp.max; i++) expect(await limitedCodeCheck(repo, `d${i}@example.com`, "192.0.2.1", wrong)).toBe("wrong");
    expect(await limitedCodeCheck(repo, "fresh@example.com", "192.0.2.1", right)).toBe("blocked");
    expect(await limitedCodeCheck(repo, "fresh@example.com", "192.0.2.2", right)).toBe("right");
  });

  it("let a whole team sign in with right codes from one network", async () => {
    for (let i = 0; i < 2 * LIMITS.wrongCodePerIp.max; i++) {
      expect(await limitedCodeCheck(repo, `team${i}@example.com`, "198.51.100.9", right)).toBe("right");
    }
  });
});
