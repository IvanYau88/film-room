import { NextResponse } from "next/server";
import { emailProblem, normalizeEmail } from "@/auth/email";
import { hashPassword, passwordProblem, usernameProblem } from "@/auth/passwords";
import { allowSignUp } from "@/auth/rate-limit";
import { authConfig, clientIp, startSession } from "@/auth/server";
import { accountSession } from "@/auth/session";
import { getRepo } from "@/db";
import { emailConfig } from "@/email";
import { HttpError, parseBody, route } from "../../_lib";
import { checkTeamCode, credentialsSchema, mailConfirmation, requireSecret } from "../_accounts";

/**
 * Public: create an account and sign it in. With a valid team code it joins the team straight away (an
 * invite as a player, the coach setup code as a coach); without one it waits for an invite. An email, if
 * given and the site can send email, is saved unconfirmed and mailed its confirmation link.
 */
export const POST = route(async (req: Request) => {
  const config = authConfig();
  requireSecret(config);
  const { username, password, code, email: typedEmail } = await parseBody(req, credentialsSchema);
  const email = emailConfig().ready ? normalizeEmail(typedEmail ?? "") : "";
  const problem = usernameProblem(username) ?? passwordProblem(password) ?? (email ? emailProblem(email) : null);
  if (problem) throw new HttpError(400, problem);
  const repo = await getRepo();
  const ip = await clientIp();
  if (!(await allowSignUp(repo, username, ip))) {
    throw new HttpError(429, "Too many accounts were made from here just now. Wait a while, then try again.");
  }
  const taken = () => new HttpError(409, "That username is taken. Pick another, or sign in if it is yours.");
  // Checked again by the insert, which settles a race; this only saves hashing for nothing.
  if (await repo.findAccountForSignIn(username)) throw taken();
  const role = await checkTeamCode(repo, config, username, ip, code);
  const account = await repo.createAccount({ username, passwordHash: await hashPassword(password), role });
  if (!account) throw taken();
  if (email && (await repo.setEmail(account.id, email))) mailConfirmation(account, email, config.secret!);
  await startSession(accountSession(account), config);
  return NextResponse.json({ signedIn: true }, { status: 201 });
});
