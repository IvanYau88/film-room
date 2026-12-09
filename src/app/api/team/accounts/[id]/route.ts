import { NextResponse } from "next/server";
import { z } from "zod";
import { coachOnly } from "@/auth/server";
import { getRepo } from "@/db";
import { HttpError, isPgError, isUuid, parseBody, route, type Ctx } from "../../../_lib";

const linkSchema = z.object({ playerId: z.uuid().nullable() });

/** Coach: link a player's account to their roster name (null unlinks it). */
export const PATCH = route(async (req: Request, { params }: Ctx) => {
  await coachOnly();
  const { id } = await params;
  const { playerId } = await parseBody(req, linkSchema);
  if (!isUuid(id)) throw new HttpError(404, "Account not found");
  if (playerId && (await (await getRepo()).getPlayer(playerId))?.team) {
    throw new HttpError(400, "Only our own players have accounts, not another team's");
  }
  const account = await (await getRepo()).linkAccount(id, playerId).catch((error: unknown) => {
    if (isPgError(error, "23505", "accounts_player_id_unique")) throw new HttpError(409, "That player is already linked to another account");
    if (isPgError(error, "23503")) throw new HttpError(404, "Player not found");
    throw error;
  });
  if (!account) throw new HttpError(404, "Account not found");
  return NextResponse.json({ linked: account.playerId });
});

/** Coach: take an account off the team. It is signed out and sees only the waiting page until invited again. */
export const DELETE = route(async (_req: Request, { params }: Ctx) => {
  const coach = await coachOnly();
  const { id } = await params;
  if (id === coach.accountId) throw new HttpError(400, "You cannot take yourself off the team");
  const repo = await getRepo();
  const account = isUuid(id) ? await repo.getAccount(id) : null;
  if (!account?.role) throw new HttpError(404, "Account not found");
  if (account.admin && !coach.admin) throw new HttpError(403, "Only an admin can take an admin off the team");
  if (!(await repo.removeFromTeam(id))) throw new HttpError(404, "Account not found");
  return new NextResponse(null, { status: 204 });
});
