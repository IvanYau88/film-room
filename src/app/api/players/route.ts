import { NextResponse } from "next/server";
import { z } from "zod";
import { coachOnly } from "@/auth/server";
import { getRepo } from "@/db";
import { JERSEY_NUMBER } from "@/tracking/numbers";
import { HttpError, isPgError, parseBody, route } from "../_lib";

const playerNameSchema = z.object({
  name: z.string().trim().min(1).max(60),
  /** Another team's name for an opponent; left out for our own team. */
  team: z.string().trim().max(60).optional(),
  number: z.string().trim().regex(JERSEY_NUMBER, "A jersey number is one or two digits").optional(),
});

export const GET = route(async () => {
  await coachOnly();
  return NextResponse.json({ players: await (await getRepo()).listPlayers() });
});

export const POST = route(async (req: Request) => {
  await coachOnly();
  const { name, team, number } = await parseBody(req, playerNameSchema);
  const repo = await getRepo();
  let player = await repo.createPlayer(name, team ?? "").catch((error: unknown) => {
    if (isPgError(error, "23505", "players_team_name_lower_idx")) throw new HttpError(409, "That team already has a player with that name");
    throw error;
  });
  if (number) player = (await repo.setPlayerNumber(player.id, number)) ?? player;
  return NextResponse.json({ player }, { status: 201 });
});
