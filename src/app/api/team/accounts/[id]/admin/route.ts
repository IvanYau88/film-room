import { NextResponse } from "next/server";
import { z } from "zod";
import { adminOnly } from "@/auth/server";
import { getRepo } from "@/db";
import { HttpError, isUuid, parseBody, route, type Ctx } from "../../../../_lib";

const bodySchema = z.object({ admin: z.boolean() });

/**
 * Admin: make a coach an admin, or an admin a plain coach. The team always keeps one admin, so the last
 * one cannot stop being one.
 */
export const PUT = route(async (req: Request, { params }: Ctx) => {
  await adminOnly();
  const { id } = await params;
  const { admin } = await parseBody(req, bodySchema);
  const repo = await getRepo();
  const account = isUuid(id) ? await repo.getAccount(id) : null;
  if (account?.role !== "coach") throw new HttpError(404, "Coach not found");
  const updated = await repo.setAdmin(id, admin);
  if (!updated) throw new HttpError(409, "The team needs an admin: make another coach an admin first");
  return NextResponse.json({ admin: updated.admin });
});
