import { NextResponse } from "next/server";
import { z } from "zod";
import { hashPassword, PASSWORD_MAX, passwordProblem, verifyPassword } from "@/auth/passwords";
import { limitedCheck } from "@/auth/rate-limit";
import { authConfig, clientIp, requireAccount, startSession } from "@/auth/server";
import { accountSession } from "@/auth/session";
import { getRepo } from "@/db";
import { HttpError, parseBody, route } from "../../_lib";

const bodySchema = z.object({ current: z.string().max(PASSWORD_MAX), password: z.string().max(PASSWORD_MAX) });

/**
 * Any signed-in account: change its own password, given the current one (also after the coach's reset).
 * Every other session of the account ends; this browser stays signed in.
 */
export const POST = route(async (req: Request) => {
  const account = await requireAccount();
  const { current, password } = await parseBody(req, bodySchema);
  const problem = passwordProblem(password);
  if (problem) throw new HttpError(400, problem);
  if (password === current) throw new HttpError(400, "Choose a password different from the current one");
  const repo = await getRepo();
  const outcome = await limitedCheck(repo, "password", account.username, await clientIp(), async () => {
    const hash = await repo.getPasswordHash(account.id);
    return hash !== null && (await verifyPassword(current, hash));
  });
  if (outcome === "blocked") throw new HttpError(429, "Too many wrong passwords. Wait 15 minutes, then try again.");
  if (outcome === "wrong") throw new HttpError(400, "Your current password is not right");
  const updated = await repo.setPassword(account.id, await hashPassword(password), { temporary: false });
  if (!updated) throw new HttpError(401, "Sign in first");
  await startSession(accountSession(updated), authConfig());
  return NextResponse.json({ changed: true });
});
