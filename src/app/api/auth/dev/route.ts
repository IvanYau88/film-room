import { NextResponse } from "next/server";
import { z } from "zod";
import { authConfig, startSession } from "@/auth/server";
import { getRepo } from "@/db";
import { HttpError, parseBody, route } from "../../_lib";

const bodySchema = z.discriminatedUnion("as", [
  z.object({ as: z.literal("admin") }),
  z.object({ as: z.literal("coach") }),
  z.object({ as: z.literal("player"), playerId: z.uuid() }),
]);

/** Local development without `AUTH_SECRET` only: sign in as an admin, a coach or any player. 404 everywhere else. */
export const POST = route(async (req: Request) => {
  const config = authConfig();
  if (!config.devSignIn) throw new HttpError(404, "Not found");
  const body = await parseBody(req, bodySchema);
  if (body.as === "admin" || body.as === "coach") {
    await startSession({ kind: body.as === "admin" ? "dev-admin" : "dev-coach" }, config);
  } else {
    if (!(await (await getRepo()).getPlayer(body.playerId))) throw new HttpError(404, "Player not found");
    await startSession({ kind: "dev-player", playerId: body.playerId }, config);
  }
  return NextResponse.json({ signedIn: true });
});
