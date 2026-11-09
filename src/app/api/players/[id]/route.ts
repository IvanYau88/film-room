import { NextResponse } from "next/server";
import { z } from "zod";
import { coachOnly } from "@/auth/server";
import { looksLikeEmail, normalizeEmail } from "@/auth/config";
import { getRepo } from "@/db";
import type { RosterEntry } from "@/lib/types";
import { HttpError, parseBody, route, type Ctx } from "../../_lib";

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

function isUniqueViolation(error: unknown): boolean {
  const e = error as { code?: string; cause?: { code?: string } };
  return e?.code === "23505" || e?.cause?.code === "23505";
}

export const PATCH = route(async (req: Request, { params }: Ctx) => {
  await coachOnly();
  const { id } = await params;
  const body = await parseBody(req, schema);
  const repo = await getRepo();
  // The email first: it is the change that can be refused, and then nothing is half-saved.
  if (body.email !== undefined) {
    try {
      if (!(await repo.setPlayerEmail(id, body.email))) throw new HttpError(404, "Player not found");
    } catch (error) {
      if (isUniqueViolation(error)) throw new HttpError(409, "That email is already linked to another player");
      throw error;
    }
  }
  if (body.name !== undefined && !(await repo.renamePlayer(id, body.name))) throw new HttpError(404, "Player not found");
  const player: RosterEntry | undefined = (await repo.listRoster()).find((p) => p.id === id);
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
