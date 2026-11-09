import { NextResponse } from "next/server";
import { z } from "zod";
import { coachOnly } from "@/auth/server";
import { getRepo } from "@/db";
import { clampRange } from "@/lib/clip-range";
import { clipFields } from "../../clips-schema";
import { HttpError, parseBody, route, type Ctx } from "../../_lib";

const patchSchema = z.object(clipFields).partial();

export const PATCH = route(async (req: Request, { params }: Ctx) => {
  await coachOnly();
  const { id } = await params;
  const body = await parseBody(req, patchSchema);
  const repo = await getRepo();
  const existing = await repo.getClip(id);
  if (!existing) throw new HttpError(404, "Clip not found");

  const patch: Parameters<typeof repo.updateClip>[1] = { ...body };
  if (body.startSec !== undefined || body.endSec !== undefined) {
    const film = await repo.getFilm(existing.filmId);
    const range = clampRange(
      { start: body.startSec ?? existing.startSec, end: body.endSec ?? existing.endSec },
      film?.durationSec,
    );
    patch.startSec = range.start;
    patch.endSec = range.end;
  }
  const clip = await repo.updateClip(id, patch);
  if (!clip) throw new HttpError(404, "Clip not found");
  return NextResponse.json({ clip });
});

export const DELETE = route(async (_req: Request, { params }: Ctx) => {
  await coachOnly();
  const { id } = await params;
  const ok = await (await getRepo()).deleteClip(id);
  if (!ok) throw new HttpError(404, "Clip not found");
  return new NextResponse(null, { status: 204 });
});
