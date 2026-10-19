import { NextResponse } from "next/server";
import { z } from "zod";
import { getRepo } from "@/db";
import { HttpError, parseBody, route, type Ctx } from "../../_lib";

const schema = z.object({ name: z.string().trim().min(1).max(60) });

export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const { name } = await parseBody(req, schema);
  const player = await (await getRepo()).renamePlayer(id, name);
  if (!player) throw new HttpError(404, "Player not found");
  return NextResponse.json({ player });
});

export const DELETE = route(async (_req: Request, { params }: Ctx) => {
  const { id } = await params;
  const ok = await (await getRepo()).deletePlayer(id);
  if (!ok) throw new HttpError(404, "Player not found");
  return new NextResponse(null, { status: 204 });
});
