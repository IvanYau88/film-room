import { NextResponse } from "next/server";
import { z } from "zod";
import { coachOnly } from "@/auth/server";
import { getRepo } from "@/db";
import { SECTION_KINDS } from "@/lib/sections";
import { HttpError, parseBody, route, type Ctx } from "../../../_lib";

const putSchema = z.object({
  sections: z
    .array(
      z
        .object({
          startSec: z.number().min(0).max(60 * 60 * 24),
          endSec: z.number().min(0).max(60 * 60 * 24),
          kind: z.enum(SECTION_KINDS),
        })
        .refine((s) => s.endSec > s.startSec, "endSec must be after startSec"),
    )
    .max(200),
});

/** The film's practice sections (`src/lib/sections.ts`). */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  await coachOnly();
  const { id } = await params;
  const repo = await getRepo();
  if (!(await repo.getFilm(id))) throw new HttpError(404, "Film not found");
  return NextResponse.json({ sections: await repo.listSections(id) });
});

/** Replace them; the client places each one with `placeSection`, so they do not overlap. */
export const PUT = route(async (req: Request, { params }: Ctx) => {
  await coachOnly();
  const { id } = await params;
  const { sections } = await parseBody(req, putSchema);
  const repo = await getRepo();
  if (!(await repo.getFilm(id))) throw new HttpError(404, "Film not found");
  return NextResponse.json({ sections: await repo.setSections(id, sections) });
});
