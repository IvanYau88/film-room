import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { AuthConfig } from "./config";
import { hashPassword, verifyPassword } from "./passwords";
import { createSessionToken, readSessionToken, SESSION_DAYS, type SessionSubject } from "./session";
import { resolveSession, type Account, type SessionStore } from "./viewer";

// Invariants of signing in (docs/invariants.md): a session reads back as exactly who it was made for, under
// its own secret, until it expires or the account's session version moves on; a password verifies its hash.

const subject: fc.Arbitrary<SessionSubject> = fc.oneof(
  fc.record({ kind: fc.constant("account" as const), accountId: fc.uuid({ version: 4 }), version: fc.integer({ min: 1, max: 1_000_000 }) }),
  fc.constant({ kind: "dev-admin" as const }),
  fc.constant({ kind: "dev-coach" as const }),
  fc.record({ kind: fc.constant("dev-player" as const), playerId: fc.uuid({ version: 4 }) }),
);
const secret = fc.string({ minLength: 32, maxLength: 64 });
const now = fc.integer({ min: Date.UTC(2024, 0, 1), max: Date.UTC(2040, 0, 1) });
const DAY = 86_400_000;

describe("session tokens", () => {
  it("read back as exactly their subject under their secret until they expire, and as nobody after", () => {
    fc.assert(
      fc.property(subject, secret, now, fc.integer({ min: 0, max: SESSION_DAYS * DAY + DAY }), (s, key, at, later) => {
        const token = createSessionToken(s, key, at);
        const read = readSessionToken(token, key, at + later);
        // Expiry is kept in whole seconds: up to a second sooner than 90 days to the millisecond.
        if (later < SESSION_DAYS * DAY - 1000) expect(read).toEqual(s);
        if (later >= SESSION_DAYS * DAY) expect(read).toBeNull();
      }),
      { numRuns: 300 },
    );
  });

  it("read as nobody under another secret", () => {
    fc.assert(
      fc.property(subject, secret, secret, now, (s, key, other, at) => {
        fc.pre(key !== other);
        expect(readSessionToken(createSessionToken(s, key, at), other, at)).toBeNull();
      }),
      { numRuns: 300 },
    );
  });

  it("never read as anyone after any one character is changed, added or taken out", () => {
    // A forged or damaged cookie is nobody, never someone else.
    fc.assert(
      fc.property(subject, secret, now, fc.nat(), fc.constantFrom("change", "insert", "delete"), fc.string({ minLength: 1, maxLength: 1 }), (s, key, at, pos, how, ch) => {
        const token = createSessionToken(s, key, at);
        const k = pos % token.length;
        const edited =
          how === "change" ? token.slice(0, k) + ch + token.slice(k + 1) : how === "insert" ? token.slice(0, k) + ch + token.slice(k) : token.slice(0, k) + token.slice(k + 1);
        fc.pre(edited !== token);
        expect(readSessionToken(edited, key, at)).toBeNull();
      }),
      { numRuns: 1000 },
    );
  });

  it("stop counting once the account's session version moves on, and dev sign-ins once it is off", async () => {
    const config = (devSignIn: boolean): AuthConfig => ({ secret: "x".repeat(32), coachSetupCode: null, devSignIn, production: false, problems: [] });
    await fc.assert(
      fc.asyncProperty(subject, fc.integer({ min: -3, max: 3 }), fc.boolean(), fc.constantFrom<Account["role"]>("coach", "player", null), async (s, bump, devSignIn, role) => {
        const version = s.kind === "account" ? s.version : 1;
        const account: Account = { id: s.kind === "account" ? s.accountId : "none", username: "someone", role, playerId: null, admin: false, sessionVersion: version + bump };
        const store: SessionStore = {
          getAccount: async (id) => (id === account.id ? account : null),
          getPlayer: async (id) => ({ id, name: "Zed", slug: "zed" }) as never,
        };
        const signedIn = await resolveSession(s, config(devSignIn), store);
        if (s.kind === "account" && bump !== 0) expect(signedIn).toBeNull();
        if (s.kind === "account" && bump === 0) expect(signedIn?.account?.id).toBe(s.accountId);
        if (s.kind !== "account" && !devSignIn) expect(signedIn).toBeNull();
      }),
      { numRuns: 300 },
    );
  });
});

describe("passwords", () => {
  // Well-formed text only: a lone surrogate (never typed; only a JSON escape can send one) is turned into U+FFFD
  // by the UTF-8 encoding scrypt reads, so two passwords differing only in lone surrogates verify alike.
  const password = fc.string({ unit: "grapheme", minLength: 8, maxLength: 40 });

  it("verify against their own hash, and a changed password does not", async () => {
    await fc.assert(
      fc.asyncProperty(password, fc.nat(), fc.string({ minLength: 1, maxLength: 1 }), async (p, pos, ch) => {
        const hash = await hashPassword(p);
        expect(await verifyPassword(p, hash)).toBe(true);
        const k = pos % p.length;
        const other = p.slice(0, k) + ch + p.slice(k + 1);
        fc.pre(other.normalize("NFKC") !== p.normalize("NFKC"));
        expect(await verifyPassword(other, hash)).toBe(false);
      }),
      { numRuns: 40 },
    );
  });
});
