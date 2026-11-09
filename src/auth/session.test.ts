import { describe, expect, it } from "vitest";
import { createSessionToken, readSessionToken, SESSION_DAYS } from "./session";

const SECRET = "s".repeat(40);
const now = Date.UTC(2026, 10, 9);
const DAY = 86_400_000;

describe("session token", () => {
  it("reads back its subject until it expires", () => {
    for (const subject of [
      { kind: "account", accountId: "0b5a3c1e-8a1b-4c55-9a51-0e5d6f0b1a2c", version: 3 },
      { kind: "dev-coach" },
      { kind: "dev-player", playerId: "6f1d1c1e-8a1b-4c55-9a51-0e5d6f0b1a2c" },
    ] as const) {
      const token = createSessionToken(subject, SECRET, now);
      expect(readSessionToken(token, SECRET, now)).toEqual(subject);
      expect(readSessionToken(token, SECRET, now + (SESSION_DAYS - 1) * DAY)).toEqual(subject);
      expect(readSessionToken(token, SECRET, now + (SESSION_DAYS + 1) * DAY)).toBeNull();
    }
  });

  it("rejects another secret, a changed payload and malformed tokens", () => {
    const token = createSessionToken({ kind: "account", accountId: "0b5a3c1e-8a1b-4c55-9a51-0e5d6f0b1a2c", version: 1 }, SECRET, now);
    expect(readSessionToken(token, "t".repeat(40), now)).toBeNull();
    const [, mac] = token.split(".");
    const forged = Buffer.from(
      JSON.stringify({ sub: { kind: "account", accountId: "6f1d1c1e-8a1b-4c55-9a51-0e5d6f0b1a2c", version: 1 }, exp: 9_999_999_999 }),
    ).toString("base64url");
    expect(readSessionToken(`${forged}.${mac}`, SECRET, now)).toBeNull();
    for (const bad of [undefined, "", "abc", "a.b.c", `.${mac}`, `${token}x`, "x".repeat(3000)]) {
      expect(readSessionToken(bad, SECRET, now)).toBeNull();
    }
  });

  it("rejects a correctly signed payload of the wrong shape", async () => {
    const { createHmac } = await import("node:crypto");
    const payload = Buffer.from(JSON.stringify({ sub: { kind: "coach" }, exp: 9_999_999_999 })).toString("base64url");
    const mac = createHmac("sha256", SECRET).update(`film-room-session:v2:${payload}`).digest("base64url");
    expect(readSessionToken(`${payload}.${mac}`, SECRET, now)).toBeNull();
  });
});
