import { NextResponse } from "next/server";
import { z } from "zod";
import { coachOnly } from "@/auth/server";
import { getRepo } from "@/db";
import { HttpError, parseBody, route, type Ctx } from "../../_lib";

const patchSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    filmedOn: z.iso.date(),
    durationSec: z.number().positive().max(60 * 60 * 24),
    /** The teams playing ("" is ours); empty means our team only. */
    teams: z.array(z.string().trim().max(60)).max(4),
  })
  .partial();

export const PATCH = route(async (req: Request, { params }: Ctx) => {
  await coachOnly();
  const { id } = await params;
  const patch = await parseBody(req, patchSchema);
  const film = await (await getRepo()).updateFilm(id, patch);
  if (!film) throw new HttpError(404, "Film not found");
  return NextResponse.json({ film });
});

export const DELETE = route(async (_req: Request, { params }: Ctx) => {
  await coachOnly();
  const { id } = await params;
  const ok = await (await getRepo()).deleteFilm(id);
  if (!ok) throw new HttpError(404, "Film not found");
  return new NextResponse(null, { status: 204 });
});
