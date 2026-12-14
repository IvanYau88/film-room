import { after } from "next/server";
import { z } from "zod";
import type { AuthConfig } from "@/auth/config";
import { createEmailToken, EMAIL_MAX, verifyEmailMessage } from "@/auth/email";
import { createMailer, emailConfig } from "@/email";
import { normalizeUsername, PASSWORD_MAX, USERNAME_MAX } from "@/auth/passwords";
import { limitedCheck } from "@/auth/rate-limit";
import { roleForCode } from "@/auth/team-codes";
import type { AccountRole } from "@/auth/viewer";
import type { Repo } from "@/db/repo";
import { HttpError } from "../_lib";

/** Shared by the sign-in and sign-up forms; the routes check usernames and passwords themselves. */
export const credentialsSchema = z.object({
  username: z.string().max(USERNAME_MAX + 50).transform(normalizeUsername),
  password: z.string().max(PASSWORD_MAX),
  /** A team invite or the coach setup code: typed, or carried in from an invite link. */
  code: z.string().max(200).optional(),
  /** Sign-up only, optional: an email to confirm, for password reset links. */
  email: z.string().max(EMAIL_MAX + 50).optional(),
});

/**
 * The role a typed team code gives, checked under the wrong-code throttle for `username`. Refuses a wrong
 * code (400) and too many of them (429); an empty code is no code.
 */
export async function checkTeamCode(repo: Repo, config: AuthConfig, username: string, ip: string, code: string | undefined): Promise<AccountRole | null> {
  if (!code?.trim()) return null;
  let role: AccountRole | null = null;
  const outcome = await limitedCheck(repo, "code", username, ip, async () => {
    role = roleForCode(code, await repo.getInviteCode(), config.coachSetupCode);
    return role !== null;
  });
  if (outcome === "blocked") throw new HttpError(429, "Too many wrong invite codes. Wait 15 minutes, then try again.");
  if (outcome === "wrong") throw new HttpError(400, "That invite code is not valid. Ask your coach for the current invite link.");
  return role;
}

export function requireSecret(config: AuthConfig): void {
  if (!config.secret) throw new HttpError(503, "Sign-in is not set up on this server");
}

/**
 * Mail the link confirming `email` for `account`, once the response has gone: how long a send takes must not
 * hold up the page, and a failed send is logged for whoever runs the site, not shown as an error.
 */
export function mailConfirmation(account: { id: string; username: string }, email: string, secret: string): void {
  const mailer = createMailer();
  const { appUrl } = emailConfig();
  if (!mailer || !appUrl) return;
  const link = `${appUrl}/verify-email?token=${createEmailToken(account.id, email, secret)}`;
  after(() => mailer.send({ to: email, ...verifyEmailMessage(account.username, link) }).catch((error) => console.error("confirmation email not sent", error)));
}
