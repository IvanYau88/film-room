import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectPglite, migrate, type DbHandle } from "@/db/connect";
import { createRepo, type Repo } from "@/db/repo";
import { allowSignUp, limitedCheck, LIMITS, type Secret } from "./rate-limit";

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

describe("sign-up throttles", () => {
  it("cap attempts per username", async () => {
    for (let i = 0; i < LIMITS.signUpPerUsername.max; i++) expect(await allowSignUp(repo, "a", `10.0.0.${i}`)).toBe(true);
    expect(await allowSignUp(repo, "a", "10.0.1.1")).toBe(false);
    expect(await allowSignUp(repo, "b", "10.0.1.1")).toBe(true);
  });

  it("let a whole team sign up from one network, within reason", async () => {
    for (let i = 0; i < 30; i++) expect(await allowSignUp(repo, `p${i}`, "198.51.100.7")).toBe(true);
    for (let i = 30; i < LIMITS.signUpPerIp.max; i++) await allowSignUp(repo, `p${i}`, "198.51.100.7");
    expect(await allowSignUp(repo, "one-too-many", "198.51.100.7")).toBe(false);
  });
});

describe("password and team code throttles", () => {
  const wrong = async () => false;
  const right = async () => true;

  it("block one IP's checks for a username after too many wrong ones, until a right one clears it", async () => {
    const max = LIMITS.wrongPasswordPerAccountIp.max;
    for (let i = 0; i < max; i++) expect(await limitedCheck(repo, "password", "c@example.com", "10.1.0.1", wrong)).toBe("wrong");
    let asked = false;
    const spy = async () => (asked = true);
    expect(await limitedCheck(repo, "password", "c@example.com", "10.1.0.1", spy)).toBe("blocked");
    expect(asked).toBe(false);
    await repo.rateLimitReset("wrong-password:username-ip:c@example.com:10.1.0.1");
    expect(await limitedCheck(repo, "password", "c@example.com", "10.1.0.1", right)).toBe("right");
    for (let i = 0; i < max; i++) expect(await limitedCheck(repo, "password", "c@example.com", "10.1.0.1", wrong)).toBe("wrong");
  });

  it("let the owner sign in while a stranger is locked out guessing their username", async () => {
    for (let i = 0; i < LIMITS.wrongPasswordPerAccountIp.max; i++) expect(await limitedCheck(repo, "password", "coach", "203.0.113.66", wrong)).toBe("wrong");
    expect(await limitedCheck(repo, "password", "coach", "203.0.113.66", right)).toBe("blocked");
    expect(await limitedCheck(repo, "password", "coach", "198.51.100.40", right)).toBe("right");
  });

  it("still cap a username's wrong passwords spread over many networks", async () => {
    const perIp = LIMITS.wrongPasswordPerAccountIp.max;
    const ips = LIMITS.wrongPasswordPerAccount.max / perIp;
    for (let n = 0; n < ips; n++) {
      for (let i = 0; i < perIp; i++) expect(await limitedCheck(repo, "password", "spread", `10.9.${n}.1`, wrong)).toBe("wrong");
    }
    expect(await limitedCheck(repo, "password", "spread", "10.9.250.1", right)).toBe("blocked");
  });

  it("let no more concurrent checks through than the cap", async () => {
    let asked = 0;
    const slowWrong = async () => {
      asked++;
      await new Promise((r) => setTimeout(r, 5));
      return false;
    };
    const results = await Promise.all(
      Array.from({ length: 4 * LIMITS.wrongPasswordPerAccountIp.max }, () => limitedCheck(repo, "password", "burst@example.com", "10.2.0.1", slowWrong)),
    );
    expect(asked).toBe(LIMITS.wrongPasswordPerAccountIp.max);
    expect(results.filter((r) => r === "wrong")).toHaveLength(LIMITS.wrongPasswordPerAccountIp.max);
  });

  it("do not count a check that got no answer", async () => {
    const down = async (): Promise<boolean> => {
      throw new Error("database is down");
    };
    for (let i = 0; i < 3 * LIMITS.wrongPasswordPerAccountIp.max; i++) {
      await expect(limitedCheck(repo, "password", "outage@example.com", "10.3.0.1", down)).rejects.toThrow("database is down");
    }
    for (let i = 0; i < LIMITS.wrongPasswordPerAccountIp.max; i++) expect(await limitedCheck(repo, "password", "outage@example.com", "10.3.0.1", wrong)).toBe("wrong");
    expect(await limitedCheck(repo, "password", "outage@example.com", "10.3.0.1", right)).toBe("blocked");
  });

  it("do not count refused checks, so one locked-out username cannot lock out its network", async () => {
    const ip = "198.51.100.20";
    for (let i = 0; i < LIMITS.wrongPasswordPerAccountIp.max; i++) expect(await limitedCheck(repo, "password", "locked@example.com", ip, wrong)).toBe("wrong");
    for (let i = 0; i < 4 * LIMITS.wrongPasswordPerIp.max; i++) expect(await limitedCheck(repo, "password", "locked@example.com", ip, right)).toBe("blocked");
    expect(await limitedCheck(repo, "password", "teammate@example.com", ip, right)).toBe("right");

    const busyIp = "198.51.100.21";
    for (let i = 0; i < LIMITS.wrongPasswordPerIp.max; i++) expect(await limitedCheck(repo, "password", `e${i}@example.com`, busyIp, wrong)).toBe("wrong");
    for (let i = 0; i < 4 * LIMITS.wrongPasswordPerAccountIp.max; i++) expect(await limitedCheck(repo, "password", "roamer@example.com", busyIp, right)).toBe("blocked");
    expect(await limitedCheck(repo, "password", "roamer@example.com", "198.51.100.22", right)).toBe("right");
  });

  it("block an IP that tries wrong passwords across many usernames", async () => {
    for (let i = 0; i < LIMITS.wrongPasswordPerIp.max; i++) expect(await limitedCheck(repo, "password", `d${i}@example.com`, "192.0.2.1", wrong)).toBe("wrong");
    expect(await limitedCheck(repo, "password", "fresh@example.com", "192.0.2.1", right)).toBe("blocked");
    expect(await limitedCheck(repo, "password", "fresh@example.com", "192.0.2.2", right)).toBe("right");
  });

  it("let a whole team sign in with right passwords from one network", async () => {
    for (let i = 0; i < 2 * LIMITS.wrongPasswordPerIp.max; i++) {
      expect(await limitedCheck(repo, "password", `team${i}@example.com`, "198.51.100.9", right)).toBe("right");
    }
  });

  it("count wrong passwords and wrong team codes separately", async () => {
    const both: Secret[] = ["password", "code"];
    for (let i = 0; i < LIMITS.wrongPasswordPerAccountIp.max; i++) await limitedCheck(repo, "password", "split", "10.4.0.1", wrong);
    expect(await limitedCheck(repo, "password", "split", "10.4.0.1", right)).toBe("blocked");
    expect(await limitedCheck(repo, "code", "split", "10.4.0.1", right)).toBe("right");
    for (const secret of both) await repo.rateLimitReset(`wrong-${secret}:username:split`);
  });
});
