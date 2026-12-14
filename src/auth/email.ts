import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

/**
 * An account's own email (README "Team login"): optional, only for password reset links, which go only to a
 * confirmed address. Confirming uses a signed link rather than a stored token: it holds the account and the
 * address, so saving a different address turns every older link off.
 */

export const EMAIL_MAX = 254;
/** A confirmation link is good for a day: long enough to find the email later, short enough to go stale. */
export const VERIFY_HOURS = 24;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Why a (normalized) email is not usable, or null. Only its shape: the confirmation link proves the rest. */
export function emailProblem(email: string): string | null {
  if (email.length > EMAIL_MAX || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "That does not look like an email address";
  return null;
}

const payloadSchema = z.object({ a: z.uuid(), e: z.string().max(EMAIL_MAX), x: z.int().positive() });

function mac(secret: string, payload: string): string {
  return createHmac("sha256", secret).update(`film-room-verify-email:v1:${payload}`).digest("base64url");
}

/** A link token confirming `email` for `accountId`, signed with `AUTH_SECRET`. */
export function createEmailToken(accountId: string, email: string, secret: string, nowMs: number = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ a: accountId, e: email, x: Math.floor(nowMs / 1000) + VERIFY_HOURS * 3600 })).toString("base64url");
  return `${payload}.${mac(secret, payload)}`;
}

/** The account and email of a valid, unexpired token, else null. */
export function readEmailToken(token: string | undefined, secret: string, nowMs: number = Date.now()): { accountId: string; email: string } | null {
  if (!token || token.length > 1024) return null;
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined) return null;
  const expected = Buffer.from(mac(secret, payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  const result = payloadSchema.safeParse(parsed);
  if (!result.success || result.data.x * 1000 <= nowMs) return null;
  return { accountId: result.data.a, email: result.data.e };
}

export function verifyEmailMessage(username: string, link: string) {
  return {
    subject: "Confirm your email for Film Room",
    text: [
      `Confirm this email for the Film Room account "${username}", so you can reset your password by email if you forget it:`,
      "",
      link,
      "",
      `The link works for ${VERIFY_HOURS} hours.`,
      "",
      "If you did not ask for this, ignore this email.",
    ].join("\n"),
  };
}
