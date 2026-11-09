import { NextResponse } from "next/server";
import { coachOnly } from "@/auth/server";
import { getRepo } from "@/db";
import { HttpError, isUuid, route, type Ctx } from "../../../_lib";

/** Clear every drawing on a clip. */
export const DELETE = route(async (_req: Request, { params }: Ctx) => {
  await coachOnly();
  const { id } = await params;
  if (!isUuid(id) || !(await (await getRepo()).clearStrokes(id))) throw new HttpError(404, "Clip not found");
  return new NextResponse(null, { status: 204 });
});
