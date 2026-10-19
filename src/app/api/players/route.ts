import { NextResponse } from "next/server";
import { z } from "zod";
import { getRepo } from "@/db";
import { parseBody, route } from "../_lib";

const playerNameSchema = z.object({ name: z.string().trim().min(1).max(60) });

export const GET = route(async () => {
  return NextResponse.json({ players: await (await getRepo()).listPlayers() });
});

export const POST = route(async (req: Request) => {
  const { name } = await parseBody(req, playerNameSchema);
  const player = await (await getRepo()).createPlayer(name);
  return NextResponse.json({ player }, { status: 201 });
});
