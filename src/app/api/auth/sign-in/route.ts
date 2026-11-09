import { NextResponse } from "next/server";
import { verifyAccountPassword } from "@/auth/passwords";
import { limitedCheck } from "@/auth/rate-limit";
import { authConfig, clientIp, startSession } from "@/auth/server";
import { accountSession } from "@/auth/session";
import { getRepo } from "@/db";
import { HttpError, parseBody, route } from "../../_lib";
import { checkTeamCode, credentialsSchema, requireSecret } from "../_accounts";

/**
 * Public: sign in with a username and password. From an invite link the team code comes along, and a
 * valid one puts the account on the team as it signs in.
 */
export const POST = route(async (req: Request) => {
  const config = authConfig();
  requireSecret(config);
  const { username, password, code } = await parseBody(req, credentialsSchema);
  const repo = await getRepo();
  const ip = await clientIp();
  const found = await repo.findAccountForSignIn(username);
  const outcome = await limitedCheck(repo, "password", username, ip, () => verifyAccountPassword(password, found?.passwordHash ?? null));
  if (outcome === "blocked") throw new HttpError(429, "Too many wrong passwords. Wait 15 minutes, then try again.");
  if (outcome === "wrong" || !found) throw new HttpError(400, "Wrong username or password");
  let account = found.account;
  const role = await checkTeamCode(repo, config, username, ip, code);
  if (role) account = (await repo.joinTeam(account.id, role)) ?? account;
  await startSession(accountSession(account), config);
  return NextResponse.json({ signedIn: true });
});
