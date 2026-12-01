import { NextResponse } from "next/server";
import { coachOnly } from "@/auth/server";
import { getRepo } from "@/db";
import { HttpError, isUuid, route, type Ctx } from "../../../_lib";

/** Coach: remove a helper key. A helper using it is refused from its next call. */
export const DELETE = route(async (_req: Request, { params }: Ctx) => {
  await coachOnly();
  const { id } = await params;
  if (!isUuid(id)) throw new HttpError(404, "No such key");
  return NextResponse.json({ keys: await (await getRepo()).deleteHelperKey(id) });
});
