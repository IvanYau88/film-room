import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import { authConfig, requireSignedIn, VIEW_COOKIE } from "@/auth/server";
import { HttpError, parseBody, route } from "../../_lib";

const bodySchema = z.object({ as: z.enum(["coach", "admin"]) });

/**
 * Admin: look at the app as a coach sees it ("coach"), or go back ("admin"). It only ever takes rights
 * away, for this browser, until switched back or signed out.
 */
export const POST = route(async (req: Request) => {
  const viewer = await requireSignedIn();
  if (viewer.role !== "coach" || !(viewer.admin || viewer.viewingAsCoach)) throw new HttpError(403, "Only an admin can do that");
  const { as } = await parseBody(req, bodySchema);
  const jar = await cookies();
  if (as === "coach") {
    jar.set(VIEW_COOKIE, "coach", { httpOnly: true, sameSite: "lax", secure: authConfig().production, path: "/" });
  } else {
    jar.delete(VIEW_COOKIE);
  }
  return NextResponse.json({ as });
});
