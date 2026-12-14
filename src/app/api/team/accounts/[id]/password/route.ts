import { NextResponse } from "next/server";
import { hashPassword, temporaryPassword } from "@/auth/passwords";
import { coachOnly } from "@/auth/server";
import { getRepo } from "@/db";
import { HttpError, isUuid, route, type Ctx } from "../../../../_lib";

/**
 * Coach: reset a team member's forgotten password, for an account with no confirmed email or a site that
 * sends none. Answers with a new
 * password, shown to the coach once, to pass on in person; the account is signed out everywhere and can
 * change the password on its account page.
 */
export const POST = route(async (_req: Request, { params }: Ctx) => {
  const coach = await coachOnly();
  const { id } = await params;
  if (id === coach.accountId) throw new HttpError(400, "Change your own password on your account page");
  const repo = await getRepo();
  const account = isUuid(id) ? await repo.getAccount(id) : null;
  if (!account?.role) throw new HttpError(404, "Account not found");
  // A new password is the account: a coach resetting an admin's would make themselves one.
  if (account.admin && !coach.admin) throw new HttpError(403, "Only an admin can reset an admin's password");
  const password = temporaryPassword();
  await repo.setPassword(id, await hashPassword(password));
  return NextResponse.json({ password });
});
