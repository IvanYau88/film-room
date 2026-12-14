import { NextResponse } from "next/server";
import { z } from "zod";
import { EMAIL_MAX, emailProblem, normalizeEmail } from "@/auth/email";
import { allow, LIMITS } from "@/auth/rate-limit";
import { authConfig, clientIp, requireAccount } from "@/auth/server";
import { getRepo } from "@/db";
import { emailConfig } from "@/email";
import { HttpError, parseBody, route } from "../../_lib";
import { mailConfirmation } from "../../auth/_accounts";

const bodySchema = z.object({ email: z.string().max(EMAIL_MAX + 50) });

/**
 * Any signed-in account: save its own email (empty removes it). A new email is unconfirmed until the account
 * opens the link mailed to it; saving the same unconfirmed email again sends a fresh link.
 */
export const POST = route(async (req: Request) => {
  const account = await requireAccount();
  const email = normalizeEmail((await parseBody(req, bodySchema)).email);
  const repo = await getRepo();
  if (!email) {
    await repo.setEmail(account.id, null);
    return NextResponse.json({ email: null, verified: false });
  }
  const problem = emailProblem(email);
  if (problem) throw new HttpError(400, problem);
  if (!emailConfig().ready) throw new HttpError(503, "Email is not set up on this site yet.");
  const own = await repo.getOwnEmail(account.id);
  if (own?.email === email && own.verified) return NextResponse.json({ email, verified: true });
  const ok = await allow(repo, [`verify-email:account:${account.id}`, LIMITS.verifyEmailPerAccount], [`verify-email:ip:${await clientIp()}`, LIMITS.verifyEmailPerIp]);
  if (!ok) throw new HttpError(429, "Too many confirmation emails just now. Wait an hour, then try again.");
  await repo.setEmail(account.id, email);
  mailConfirmation(account, email, authConfig().secret!);
  return NextResponse.json({ email, verified: false });
});
