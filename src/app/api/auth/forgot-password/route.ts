import { after, NextResponse } from "next/server";
import { z } from "zod";
import { RESET_REQUESTED, sendResetLinks } from "@/auth/password-reset";
import { USERNAME_MAX } from "@/auth/passwords";
import { allow, LIMITS } from "@/auth/rate-limit";
import { clientIp } from "@/auth/server";
import { getRepo } from "@/db";
import { createMailer, emailConfig } from "@/email";
import { HttpError, parseBody, route } from "../../_lib";

const bodySchema = z.object({ identifier: z.string().max(USERNAME_MAX + 50) });

/**
 * Public: mail a password reset link to the account a username or confirmed email names. The answer is the
 * same whether anything matched, and the mail goes out after it, so neither the words nor the time taken
 * tell anyone which accounts or emails exist.
 */
export const POST = route(async (req: Request) => {
  const mailer = createMailer();
  const { appUrl } = emailConfig();
  if (!mailer || !appUrl) throw new HttpError(503, "Password reset by email is not set up here. Ask your coach to reset it.");
  const { identifier } = await parseBody(req, bodySchema);
  if (!identifier.trim()) throw new HttpError(400, "Type your username or email");
  const repo = await getRepo();
  if (!(await allow(repo, [`reset:ip:${await clientIp()}`, LIMITS.resetPerIp]))) {
    throw new HttpError(429, "Too many reset requests from here just now. Wait an hour, then try again.");
  }
  after(() => sendResetLinks(repo, mailer, appUrl, identifier).catch((error) => console.error("password reset email not sent", error)));
  return NextResponse.json({ message: RESET_REQUESTED });
});
