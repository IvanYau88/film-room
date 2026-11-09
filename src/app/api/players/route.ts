import { NextResponse } from "next/server";
import { z } from "zod";
import { coachOnly } from "@/auth/server";
import { getRepo } from "@/db";
import { parseBody, route } from "../_lib";

const playerNameSchema = z.object({ name: z.string().trim().min(1).max(60) });

export const GET = route(async () => {
  await coachOnly();
  return NextResponse.json({ players: await (await getRepo()).listPlayers() });
});

export const POST = route(async (req: Request) => {
  await coachOnly();
  const { name } = await parseBody(req, playerNameSchema);
  const player = await (await getRepo()).createPlayer(name);
  return NextResponse.json({ player }, { status: 201 });
});
