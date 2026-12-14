import { createHash, randomBytes } from "node:crypto";
import type { Mailer } from "@/email";
import { normalizeUsername } from "./passwords";
import type { RateLimitStore } from "./rate-limit";
import { LIMITS } from "./rate-limit";

/**
 * Emailed password reset links (README "Team login"). The link carries 32 random bytes; only their SHA-256 is
 * stored (`password_resets`), so a copy of the database opens no account. A link works once, for 30 minutes.
 */

export const RESET_MINUTES = 30;
const TOKEN_BYTES = 32;

/** The one answer to every request, so nobody learns which accounts or emails exist. */
export const RESET_REQUESTED = "If that account has a confirmed email, a reset link is on its way. It works for 30 minutes.";

export function newResetToken(): string {
  return randomBytes(TOKEN_BYTES).toString("base64url");
}

/** The stored form of a token. A token is 256 random bits, so a fast hash is enough: there is nothing to guess. */
export function hashResetToken(token: string): string {
  return createHash("sha256").update(token).digest("base64url");
}

/** Only the shape of a real token is looked up. */
export const isResetToken = (token: string | null | undefined): token is string => typeof token === "string" && /^[\w-]{43}$/.test(token);

export function resetMessage(username: string, link: string) {
  return {
    subject: "Reset your Film Room password",
    text: [
      `Someone asked to reset the password for the Film Room account "${username}".`,
      "",
      "Choose a new password here:",
      link,
      "",
      `The link works once, for ${RESET_MINUTES} minutes.`,
      "",
      "If you did not ask for this, ignore this email; your password stays as it is.",
    ].join("\n"),
  };
}

export interface ResetStore extends RateLimitStore {
  /** Accounts whose username, or confirmed email, is `identifier`, with that confirmed email. */
  findResetTargets(identifier: string): Promise<Array<{ id: string; username: string; email: string }>>;
  createPasswordReset(accountId: string, tokenHash: string, expiresAt: Date): Promise<void>;
}

/**
 * Mail a reset link to each account `typed` names, by username or confirmed email (a username may be an
 * email, so one typed address can name two accounts; each gets a link for itself, to its own address).
 * Says nothing back: the caller answers `RESET_REQUESTED` whatever happens here. Requests are capped per
 * typed name, unknown ones too, and per account, so the cap tells nobody what exists either.
 */
export async function sendResetLinks(store: ResetStore, mailer: Mailer, appUrl: string, typed: string, now: Date = new Date()): Promise<number> {
  // Usernames and emails are both stored trimmed and lowercased.
  const identifier = normalizeUsername(typed);
  if (!identifier) return 0;
  const byName = await store.rateLimitHit(`reset:name:${identifier}`, LIMITS.resetPerName.windowSec);
  if (byName > LIMITS.resetPerName.max) return 0;
  let sent = 0;
  for (const account of await store.findResetTargets(identifier)) {
    const byAccount = await store.rateLimitHit(`reset:account:${account.id}`, LIMITS.resetPerAccount.windowSec);
    if (byAccount > LIMITS.resetPerAccount.max) continue;
    const token = newResetToken();
    await store.createPasswordReset(account.id, hashResetToken(token), new Date(now.getTime() + RESET_MINUTES * 60_000));
    await mailer.send({ to: account.email, ...resetMessage(account.username, `${appUrl}/reset-password?token=${token}`) });
    sent++;
  }
  return sent;
}
