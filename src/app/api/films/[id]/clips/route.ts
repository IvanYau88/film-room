import { NextResponse } from "next/server";
import { z } from "zod";
import { coachOnly } from "@/auth/server";
import { getRepo } from "@/db";
import { clampRange } from "@/lib/clip-range";
import { clipFields } from "../../../clips-schema";
import { HttpError, parseBody, route, type Ctx } from "../../../_lib";

const createSchema = z.object({
  startSec: clipFields.startSec,
  endSec: clipFields.endSec,
  tag: clipFields.tag,
  note: clipFields.note.optional(),
  coachNote: clipFields.coachNote.optional(),
  status: clipFields.status.optional(),
  playerIds: clipFields.playerIds.optional(),
});

export const GET = route(async (_req: Request, { params }: Ctx) => {
  await coachOnly();
  const { id } = await params;
  const repo = await getRepo();
  if (!(await repo.getFilm(id))) throw new HttpError(404, "Film not found");
  return NextResponse.json({ clips: await repo.listFilmClips(id) });
});

export const POST = route(async (req: Request, { params }: Ctx) => {
  await coachOnly();
  const { id } = await params;
  const body = await parseBody(req, createSchema);
  const repo = await getRepo();
  const film = await repo.getFilm(id);
  if (!film) throw new HttpError(404, "Film not found");

  const range = clampRange({ start: body.startSec, end: body.endSec }, film.durationSec);
  const clip = await repo.createClip(id, {
    startSec: range.start,
    endSec: range.end,
    tag: body.tag,
    note: body.note,
    coachNote: body.coachNote,
    status: body.status ?? "accepted",
    playerIds: body.playerIds,
  });
  return NextResponse.json({ clip }, { status: 201 });
});
