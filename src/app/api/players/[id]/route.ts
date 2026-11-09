import { NextResponse } from "next/server";
import { z } from "zod";
import { coachOnly } from "@/auth/server";
import { looksLikeEmail, normalizeEmail } from "@/auth/config";
import { getRepo } from "@/db";
import { HttpError, isPgError, parseBody, route, type Ctx } from "../../_lib";

const schema = z
  .object({
    name: z.string().trim().min(1).max(60),
    /** The email the player signs in with; empty or null unlinks it. */
    email: z
      .string()
      .max(254)
      .nullable()
      .transform((e) => (e ? normalizeEmail(e) : null))
      .refine((e) => e === null || looksLikeEmail(e), "That does not look like an email address"),
  })
  .partial();

export const PATCH = route(async (req: Request, { params }: Ctx) => {
  await coachOnly();
  const { id } = await params;
  const body = await parseBody(req, schema);
  const player = await (await getRepo()).updatePlayer(id, body).catch((error: unknown) => {
    if (isPgError(error, "23505", "players_email_idx")) throw new HttpError(409, "That email is already linked to another player");
    if (isPgError(error, "23505", "players_name_lower_idx")) throw new HttpError(409, "Another player already has that name");
    throw error;
  });
  if (!player) throw new HttpError(404, "Player not found");
  return NextResponse.json({ player });
});

export const DELETE = route(async (_req: Request, { params }: Ctx) => {
  await coachOnly();
  const { id } = await params;
  const ok = await (await getRepo()).deletePlayer(id);
  if (!ok) throw new HttpError(404, "Player not found");
  return new NextResponse(null, { status: 204 });
});
