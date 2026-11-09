import { NextResponse } from "next/server";
import { z } from "zod";
import { authConfig, clientIp, requireAccount } from "@/auth/server";
import { getRepo } from "@/db";
import { parseBody, route } from "../../_lib";
import { checkTeamCode } from "../_accounts";

const bodySchema = z.object({ code: z.string().min(1, "Enter the invite code").max(200) });

/** Any signed-in account: join the team with an invite (as a player) or the coach setup code (as a coach). */
export const POST = route(async (req: Request) => {
  const account = await requireAccount();
  const { code } = await parseBody(req, bodySchema);
  const repo = await getRepo();
  const role = await checkTeamCode(repo, authConfig(), account.username, await clientIp(), code);
  const joined = role ? await repo.joinTeam(account.id, role) : account;
  return NextResponse.json({ role: joined?.role ?? null });
});
