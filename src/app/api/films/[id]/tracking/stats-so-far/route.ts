import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { requireCoach } from "@/tracking/server";
import { loadStatsSoFar } from "@/tracking/stats-load";
import { HttpError, route, type Ctx } from "../../../../_lib";

/** Each player's clips, throws and catches from the names so far, with the share of the film named. */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const stats = await loadStatsSoFar(await getRepo(), id);
  if (!stats) throw new HttpError(404, "This film has no tracking");
  return NextResponse.json(stats);
});
