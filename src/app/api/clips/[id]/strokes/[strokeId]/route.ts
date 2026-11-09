import { NextResponse } from "next/server";
import { coachOnly } from "@/auth/server";
import { getRepo } from "@/db";
import { MAX_CLIP_STROKES } from "@/pen/strokes";
import { strokeBody } from "../../../../clips-schema";
import { HttpError, isUuid, parseBody, route, type Ctx } from "../../../../_lib";

type Params = Ctx<"id" | "strokeId">;

/** Save one stroke the coach drew on a clip. The browser makes the id, so a retry saves it once. */
export const PUT = route(async (req: Request, { params }: Params) => {
  await coachOnly();
  const { id, strokeId } = await params;
  if (!isUuid(id) || !isUuid(strokeId)) throw new HttpError(404, "Clip not found");
  const body = await parseBody(req, strokeBody);
  // A stroke on a paused frame has no time of its own along the line.
  const points = body.frozen ? body.points.map(([x, y]) => [x, y, 0] as [number, number, number]) : body.points;
  const result = await (await getRepo()).saveStroke(id, { id: strokeId, ...body, points });
  if (result === "no-clip") throw new HttpError(404, "Clip not found");
  if (result === "taken") throw new HttpError(409, "That drawing belongs to another clip");
  if (result === "full") throw new HttpError(409, `A clip can hold up to ${MAX_CLIP_STROKES} drawings`);
  return new NextResponse(null, { status: 204 });
});

/** Remove one stroke (undo). */
export const DELETE = route(async (_req: Request, { params }: Params) => {
  await coachOnly();
  const { id, strokeId } = await params;
  if (!isUuid(id) || !isUuid(strokeId) || !(await (await getRepo()).deleteStroke(id, strokeId))) {
    throw new HttpError(404, "Drawing not found");
  }
  return new NextResponse(null, { status: 204 });
});
