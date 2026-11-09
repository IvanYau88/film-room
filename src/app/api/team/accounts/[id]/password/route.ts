import { NextResponse } from "next/server";
import { hashPassword, temporaryPassword } from "@/auth/passwords";
import { coachOnly } from "@/auth/server";
import { getRepo } from "@/db";
import { HttpError, isUuid, route, type Ctx } from "../../../../_lib";

/**
 * Coach: reset a team member's forgotten password, since no email is ever sent. Answers with a temporary
 * password, shown to the coach once, to pass on in person; the account is signed out everywhere and asked
 * to choose its own password on its next sign-in.
 */
export const POST = route(async (_req: Request, { params }: Ctx) => {
  const coach = await coachOnly();
  const { id } = await params;
  if (id === coach.accountId) throw new HttpError(400, "Change your own password on your account page");
  const repo = await getRepo();
  const account = isUuid(id) ? await repo.getAccount(id) : null;
  if (!account?.role) throw new HttpError(404, "Account not found");
  const password = temporaryPassword();
  await repo.setPassword(id, await hashPassword(password), { temporary: true });
  return NextResponse.json({ password });
});
