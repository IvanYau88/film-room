import { NextResponse } from "next/server";
import { z } from "zod";
import { getRepo } from "@/db";
import { requireAdmin } from "@/tracking/server";
import { HttpError, parseBody, route, type Ctx } from "../../../../_lib";

const unit = z.number().min(0).max(1);
const putSchema = z.object({
  t: z.number().min(0).max(60 * 60 * 24),
  boxes: z.array(z.tuple([unit, unit, unit, unit])).max(300),
  unsure: z.array(z.tuple([unit, unit, unit, unit])).max(300).default([]),
  added: z.int().min(0).max(300),
  removed: z.int().min(0).max(300),
});

async function film(id: string) {
  const repo = await getRepo();
  if (!(await repo.getFilm(id))) throw new HttpError(404, "Film not found");
  return repo;
}

/** The frames the coach checked for detector training (`detector-checks.ts`). */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const repo = await film(id);
  return NextResponse.json({ checks: await repo.listDetectorChecks(id) });
});

/** Save the check of one frame: every person in it boxed. */
export const PUT = route(async (req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const body = await parseBody(req, putSchema);
  const repo = await film(id);
  return NextResponse.json({ checks: await repo.saveDetectorCheck(id, body) });
});

/** Remove a check, ?id=... */
export const DELETE = route(async (req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const checkId = new URL(req.url).searchParams.get("id") ?? "";
  const repo = await film(id);
  if (!z.uuid().safeParse(checkId).success || !(await repo.deleteDetectorCheck(id, checkId))) throw new HttpError(404, "No such check");
  return NextResponse.json({ checks: await repo.listDetectorChecks(id) });
});
