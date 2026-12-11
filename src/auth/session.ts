import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

/**
 * The app's session cookie: who signed in, signed with `AUTH_SECRET`.
 *
 * It holds the identity only (an account id and its session version, or a development pick), never a
 * role: the role is looked up on every request (`resolveSession`), so taking an account off the team
 * takes effect at once. Changing a password, the coach's password reset and taking an account off the
 * team raise the account's session version, which ends its other sessions. Changing `AUTH_SECRET` signs
 * everyone out.
 *
 * Format: `<base64url JSON payload>.<base64url HMAC-SHA256>`.
 */

export const SESSION_COOKIE = "film_room_session";
export const SESSION_DAYS = 90;

const subjectSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("account"), accountId: z.uuid(), version: z.int().positive() }),
  /** Development sign-in only (see `AuthConfig.devSignIn`). */
  z.object({ kind: z.literal("dev-admin") }),
  z.object({ kind: z.literal("dev-coach") }),
  z.object({ kind: z.literal("dev-player"), playerId: z.uuid() }),
]);

export type SessionSubject = z.infer<typeof subjectSchema>;

/** The session subject for an account, at its current session version. */
export function accountSession(account: { id: string; sessionVersion: number }): SessionSubject {
  return { kind: "account", accountId: account.id, version: account.sessionVersion };
}

const payloadSchema = z.object({ sub: subjectSchema, exp: z.int().positive() });

function mac(secret: string, payload: string): string {
  return createHmac("sha256", secret).update(`film-room-session:v2:${payload}`).digest("base64url");
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function createSessionToken(subject: SessionSubject, secret: string, nowMs: number = Date.now()): string {
  const exp = Math.floor(nowMs / 1000) + SESSION_DAYS * 24 * 3600;
  const payload = Buffer.from(JSON.stringify({ sub: subject, exp })).toString("base64url");
  return `${payload}.${mac(secret, payload)}`;
}

/** The subject of a valid, unexpired token signed with `secret`, else null. */
export function readSessionToken(token: string | undefined, secret: string, nowMs: number = Date.now()): SessionSubject | null {
  if (!token || token.length > 2048) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, signature] = parts as [string, string];
  if (!payload || !safeEqual(signature, mac(secret, payload))) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  const result = payloadSchema.safeParse(parsed);
  if (!result.success || result.data.exp * 1000 <= nowMs) return null;
  return result.data.sub;
}
