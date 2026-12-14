import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Email, Mailer } from "@/email";
import { hashResetToken, isResetToken, newResetToken, RESET_MINUTES, sendResetLinks, type ResetStore } from "./password-reset";
import { LIMITS } from "./rate-limit";

describe("reset tokens", () => {
  it("are 32 random bytes in base64url", () => {
    const tokens = new Set(Array.from({ length: 50 }, newResetToken));
    expect(tokens.size).toBe(50);
    for (const t of tokens) {
      expect(Buffer.from(t, "base64url")).toHaveLength(32);
      expect(isResetToken(t)).toBe(true);
    }
    for (const bad of [undefined, null, "", "short", `${newResetToken()}x`, "a".repeat(42) + "!"]) expect(isResetToken(bad)).toBe(false);
  });

  it("are stored as their SHA-256, never as themselves", () => {
    const token = newResetToken();
    expect(hashResetToken(token)).toBe(createHash("sha256").update(token).digest("base64url"));
    expect(hashResetToken(token)).not.toContain(token);
    expect(hashResetToken(token)).toBe(hashResetToken(token));
  });
});

function fakes(accounts: Array<{ id: string; username: string; email: string; verified: boolean }>) {
  const hits = new Map<string, number>();
  const resets: Array<{ accountId: string; tokenHash: string; expiresAt: Date }> = [];
  const sent: Email[] = [];
  const store: ResetStore = {
    async rateLimitHit(key) {
      hits.set(key, (hits.get(key) ?? 0) + 1);
      return hits.get(key)!;
    },
    async rateLimitRefund() {},
    async rateLimitReset() {},
    async findResetTargets(identifier) {
      return accounts.filter((a) => a.verified && (a.username === identifier || a.email === identifier)).map(({ id, username, email }) => ({ id, username, email }));
    },
    async createPasswordReset(accountId, tokenHash, expiresAt) {
      resets.push({ accountId, tokenHash, expiresAt });
    },
  };
  const mailer: Mailer = { provider: "test", send: async (email) => void sent.push(email) };
  return { store, mailer, resets, sent };
}

describe("sendResetLinks", () => {
  const now = new Date("2026-12-13T12:00:00Z");
  const sam = { id: "a1", username: "sam", email: "sam@example.com", verified: true };

  it("mails a 30-minute link whose token is stored only as its hash", async () => {
    const f = fakes([sam]);
    expect(await sendResetLinks(f.store, f.mailer, "https://films.example.com", " SAM ", now)).toBe(1);
    expect(f.sent[0]!.to).toBe("sam@example.com");
    const token = /reset-password\?token=([\w-]+)/.exec(f.sent[0]!.text)![1]!;
    expect(f.resets).toEqual([{ accountId: "a1", tokenHash: hashResetToken(token), expiresAt: new Date(now.getTime() + RESET_MINUTES * 60_000) }]);
    expect(f.sent[0]!.text).toContain("https://films.example.com/reset-password?token=");
    expect(f.sent[0]!.text).toMatch(/30 minutes/);
    expect(f.sent[0]!.text).toMatch(/did not ask for this, ignore/);
  });

  it("finds the account by its confirmed email too, and never mails an unconfirmed one", async () => {
    const f = fakes([sam, { id: "a2", username: "kim", email: "kim@example.com", verified: false }]);
    expect(await sendResetLinks(f.store, f.mailer, "https://x.example", "Sam@Example.com", now)).toBe(1);
    expect(await sendResetLinks(f.store, f.mailer, "https://x.example", "kim", now)).toBe(0);
    expect(await sendResetLinks(f.store, f.mailer, "https://x.example", "kim@example.com", now)).toBe(0);
    expect(f.sent.map((e) => e.to)).toEqual(["sam@example.com"]);
  });

  it("an address that is one account's username and another's email mails each its own link", async () => {
    const f = fakes([
      { id: "a1", username: "pat@example.com", email: "pat.home@example.com", verified: true },
      { id: "a2", username: "pat2", email: "pat@example.com", verified: true },
    ]);
    expect(await sendResetLinks(f.store, f.mailer, "https://x.example", "pat@example.com", now)).toBe(2);
    expect(f.sent.map((e) => e.to).sort()).toEqual(["pat.home@example.com", "pat@example.com"]);
    expect(new Set(f.resets.map((r) => r.accountId))).toEqual(new Set(["a1", "a2"]));
  });

  it("caps requests per typed name, unknown ones too, and per account, saying nothing either way", async () => {
    const f = fakes([sam]);
    for (let i = 0; i < LIMITS.resetPerName.max + 2; i++) await sendResetLinks(f.store, f.mailer, "https://x.example", "nobody", now);
    expect(f.sent).toHaveLength(0);
    for (let i = 0; i < LIMITS.resetPerAccount.max + 2; i++) {
      await sendResetLinks(f.store, f.mailer, "https://x.example", i % 2 ? "sam" : "sam@example.com", now);
    }
    expect(f.sent).toHaveLength(LIMITS.resetPerAccount.max);
  });
});
