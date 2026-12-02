import { NextResponse } from "next/server";
import { z } from "zod";
import { coachOnly } from "@/auth/server";
import { getRepo } from "@/db";
import { JERSEY_NUMBER } from "@/tracking/numbers";
import { HttpError, isPgError, parseBody, route, type Ctx } from "../../_lib";

const schema = z
  .object({
    name: z.string().trim().min(1).max(60).optional(),
    /** Jersey number, or null (or "") to clear it. */
    number: z
      .union([z.string().trim().regex(JERSEY_NUMBER, "A jersey number is one or two digits"), z.literal(""), z.null()])
      .optional(),
  })
  .refine((b) => b.name !== undefined || b.number !== undefined, "Nothing to change");

export const PATCH = route(async (req: Request, { params }: Ctx) => {
  await coachOnly();
  const { id } = await params;
  const { name, number } = await parseBody(req, schema);
  const repo = await getRepo();
  let player = await repo.getPlayer(id);
  if (!player) throw new HttpError(404, "Player not found");
  if (name !== undefined) {
    player = await repo.renamePlayer(id, name).catch((error: unknown) => {
      if (isPgError(error, "23505", "players_team_name_lower_idx")) throw new HttpError(409, "Another player already has that name");
      throw error;
    });
  }
  if (number !== undefined) player = await repo.setPlayerNumber(id, number || null);
  if (!player) throw new HttpError(404, "Player not found");
  return NextResponse.json({ player });
});

export const DELETE = route(async (_req: Request, { params }: Ctx) => {
  await coachOnly();
  const { id } = await params;
  const ok = await (await getRepo()).deletePlayer(id);
  if (!ok) throw new HttpError(404, "Player not found");
  return new NextResponse(null, { status: 204 });
});
