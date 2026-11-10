import { NextResponse } from "next/server";
import { requireSignedIn } from "@/auth/server";
import { loadClipFollow } from "@/auth/viewer";
import { getRepo } from "@/db";
import { trackingConfig } from "@/tracking/server";
import { HttpError, isUuid, route, type Ctx } from "../../../_lib";

/**
 * The boxes of a player's own named track over their own accepted clip, for their "Follow me" view
 * (`loadClipFollow`). Players only, and only while tracking is on; anyone else gets a 404 so they do not
 * learn it exists. The coach follows players through the tracking routes.
 */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  const viewer = await requireSignedIn();
  const { id } = await params;
  const path = trackingConfig().enabled && isUuid(id) ? await loadClipFollow(viewer, id, await getRepo()) : null;
  if (!path) throw new HttpError(404, "Not found");
  return NextResponse.json({ path });
});
