import { NextResponse } from "next/server";
import { coachOnly, requireSignedIn } from "@/auth/server";
import { loadClipStrokes } from "@/auth/viewer";
import { getRepo } from "@/db";
import { HttpError, isUuid, route, type Ctx } from "../../../_lib";

/** A clip's drawings, for the coach or a player who may see the clip (`loadClipStrokes`). */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  const viewer = await requireSignedIn();
  const { id } = await params;
  const strokes = isUuid(id) ? await loadClipStrokes(viewer, id, await getRepo()) : null;
  if (!strokes) throw new HttpError(404, "Clip not found");
  return NextResponse.json({ strokes });
});

/** Clear every drawing on a clip. */
export const DELETE = route(async (_req: Request, { params }: Ctx) => {
  await coachOnly();
  const { id } = await params;
  if (!isUuid(id) || !(await (await getRepo()).clearStrokes(id))) throw new HttpError(404, "Clip not found");
  return new NextResponse(null, { status: 204 });
});
