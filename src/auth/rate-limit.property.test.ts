import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { limitedCheck, LIMITS, type RateLimitStore, type Secret } from "./rate-limit";

// Property tests for bugs fixed in the sign-in throttles. The counters are kept in memory here, all in one
// window: the rules under test are about what gets counted, not the database.

class MemoryCounters implements RateLimitStore {
  counts = new Map<string, number>();
  async rateLimitHit(key: string): Promise<number> {
    const n = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, n);
    return n;
  }
  async rateLimitRefund(key: string): Promise<void> {
    this.counts.set(key, Math.max(0, (this.counts.get(key) ?? 0) - 1));
  }
  async rateLimitReset(key: string): Promise<void> {
    this.counts.delete(key);
  }
}

const secret = fc.constantFrom<Secret>("password", "code");
const capsOf = (s: Secret) =>
  s === "password"
    ? { accountIp: LIMITS.wrongPasswordPerAccountIp.max, account: LIMITS.wrongPasswordPerAccount.max, ip: LIMITS.wrongPasswordPerIp.max }
    : { accountIp: LIMITS.wrongCodePerAccountIp.max, account: LIMITS.wrongCodePerAccount.max, ip: LIMITS.wrongCodePerIp.max };

describe("wrong passwords and codes", () => {
  // b43bb94: the cap was per username from everywhere, so a stranger guessing at the coach's username locked the
  // coach out. A stranger locks out only their own network. Nine networks at five guesses each stay under the
  // looser cap per username from everywhere, which still bounds guessing spread over many more.
  it("typed by strangers on up to nine other networks never lock the owner out", async () => {
    const strangers = fc.array(fc.record({ ip: fc.integer({ min: 1, max: 9 }), owner: fc.constantFrom(false, false, false, false, true) }), { maxLength: 150, size: "max" });
    await fc.assert(
      fc.asyncProperty(secret, strangers, async (kind, guesses) => {
        const store = new MemoryCounters();
        for (const g of guesses) {
          if (g.owner) expect(await limitedCheck(store, kind, "coach", "10.0.0.100", async () => true)).toBe("right");
          else await limitedCheck(store, kind, "coach", `10.0.0.${g.ip}`, async () => false);
        }
        expect(await limitedCheck(store, kind, "coach", "10.0.0.100", async () => true)).toBe("right");
      }),
    );
  });

  // dbb86b4: a check that was refused, or that failed to get an answer, was counted as a wrong guess. Only a
  // definite wrong answer stays counted, a right one clears the username, and nothing is checked past a cap.
  it("are counted only when the answer was a definite no, and never checked past a cap", async () => {
    const attempts = fc.array(
      fc.record({ user: fc.constantFrom("ana", "bo"), ip: fc.constantFrom("10.0.0.1", "10.0.0.2", "10.0.0.3"), answer: fc.constantFrom("wrong", "wrong", "wrong", "right", "none") }),
      { maxLength: 120, size: "max" },
    );
    await fc.assert(
      fc.asyncProperty(secret, attempts, async (kind, list) => {
        const store = new MemoryCounters();
        const caps = capsOf(kind);
        // What should be counted: wrong answers per username and network, per username, and per network.
        const wrong = { accountIp: new Map<string, number>(), account: new Map<string, number>(), ip: new Map<string, number>() };
        const of = (m: Map<string, number>, k: string) => m.get(k) ?? 0;
        for (const a of list) {
          const pair = `${a.user}:${a.ip}`;
          const blocked = of(wrong.accountIp, pair) >= caps.accountIp || of(wrong.account, a.user) >= caps.account || of(wrong.ip, a.ip) >= caps.ip;
          let asked = false;
          const check = async () => {
            asked = true;
            if (a.answer === "none") throw new Error("no answer");
            return a.answer === "right";
          };
          const result = await limitedCheck(store, kind, a.user, a.ip, check).catch(() => "none");
          expect(asked).toBe(!blocked);
          expect(result).toBe(blocked ? "blocked" : a.answer);
          if (!blocked && a.answer === "wrong") {
            wrong.accountIp.set(pair, of(wrong.accountIp, pair) + 1);
            wrong.account.set(a.user, of(wrong.account, a.user) + 1);
            wrong.ip.set(a.ip, of(wrong.ip, a.ip) + 1);
          }
          if (!blocked && a.answer === "right") {
            wrong.accountIp.delete(pair);
            wrong.account.delete(a.user);
          }
          for (const user of ["ana", "bo"]) {
            expect(of(store.counts, `wrong-${kind}:username:${user}`)).toBe(of(wrong.account, user));
            for (const ip of ["10.0.0.1", "10.0.0.2", "10.0.0.3"]) expect(of(store.counts, `wrong-${kind}:username-ip:${user}:${ip}`)).toBe(of(wrong.accountIp, `${user}:${ip}`));
          }
          for (const ip of ["10.0.0.1", "10.0.0.2", "10.0.0.3"]) expect(of(store.counts, `wrong-${kind}:ip:${ip}`)).toBe(of(wrong.ip, ip));
        }
      }),
    );
  });
});
