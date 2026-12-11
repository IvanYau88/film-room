import { NextResponse } from "next/server";
import { z } from "zod";
import { adminOnly } from "@/auth/server";
import { getRepo } from "@/db";
import { helperKeyHash, newHelperKey } from "@/tracking/helper-auth";
import { HttpError, parseBody, route } from "../../_lib";

/** Admin: the tracking helper keys (names and when each was last used; never the keys). */
export const GET = route(async () => {
  await adminOnly();
  return NextResponse.json({ keys: await (await getRepo()).listHelperKeys() });
});

const MAX_KEYS = 20;

/** Admin: make a helper key. The key is in this answer only; just its hash is kept. */
export const POST = route(async (req: Request) => {
  await adminOnly();
  const { name } = await parseBody(req, z.object({ name: z.string().trim().min(1).max(60) }));
  const repo = await getRepo();
  if ((await repo.listHelperKeys()).length >= MAX_KEYS) {
    throw new HttpError(409, `At most ${MAX_KEYS} helper keys: remove one first`);
  }
  const key = newHelperKey();
  const keys = await repo.addHelperKey(name, helperKeyHash(key));
  return NextResponse.json({ key, keys }, { status: 201 });
});
