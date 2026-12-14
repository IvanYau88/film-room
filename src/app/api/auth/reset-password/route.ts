import { NextResponse } from "next/server";
import { z } from "zod";
import { hashResetToken, isResetToken } from "@/auth/password-reset";
import { hashPassword, PASSWORD_MAX, passwordProblem } from "@/auth/passwords";
import { allow, clearWrongPasswords, LIMITS } from "@/auth/rate-limit";
import { clientIp } from "@/auth/server";
import { getRepo } from "@/db";
import { HttpError, parseBody, route } from "../../_lib";

const bodySchema = z.object({ token: z.string().max(200), password: z.string().max(PASSWORD_MAX) });

export const LINK_GONE = "This link has expired or was already used. Ask for a new one.";

/**
 * Public, with an emailed reset link: set a new password. The link is used up, the account's other links go,
 * every session of the account ends, and a lockout from wrong passwords is lifted; it then signs in with
 * the new password.
 */
export const POST = route(async (req: Request) => {
  const { token, password } = await parseBody(req, bodySchema);
  // Checked before the link is used, so a too-short password does not cost the link.
  const problem = passwordProblem(password);
  if (problem) throw new HttpError(400, problem);
  if (!isResetToken(token)) throw new HttpError(400, LINK_GONE);
  const repo = await getRepo();
  const ip = await clientIp();
  if (!(await allow(repo, [`reset-use:ip:${ip}`, LIMITS.resetUsePerIp]))) {
    throw new HttpError(429, "Too many tries from here just now. Wait 15 minutes, then try again.");
  }
  const hash = await hashPassword(password);
  const accountId = await repo.usePasswordReset(hashResetToken(token));
  const account = accountId ? await repo.setPassword(accountId, hash) : null;
  if (!account) throw new HttpError(400, LINK_GONE);
  await clearWrongPasswords(repo, account.username, ip);
  return NextResponse.json({ changed: true });
});
