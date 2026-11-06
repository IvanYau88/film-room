import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { z } from "zod";
import { COACH_COOKIE, COACH_SESSION_DAYS, createSessionToken, passcodeMatches } from "@/tracking/coach";
import { trackingConfig } from "@/tracking/server";
import { HttpError, parseBody, route } from "../../_lib";

const bodySchema = z.object({ passcode: z.string().min(1).max(200) });

/** Exchange the coach passcode for a signed HttpOnly session cookie. */
export const POST = route(async (req: Request) => {
  const config = trackingConfig();
  if (!config.enabled || !config.passcode) throw new HttpError(404, "Not found");
  const { passcode } = await parseBody(req, bodySchema);
  if (!passcodeMatches(passcode, config.passcode)) throw new HttpError(401, "Wrong passcode");
  (await cookies()).set(COACH_COOKIE, createSessionToken(config.passcode), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: COACH_SESSION_DAYS * 24 * 3600,
  });
  return NextResponse.json({ coach: true });
});

export const DELETE = route(async () => {
  (await cookies()).delete(COACH_COOKIE);
  return new NextResponse(null, { status: 204 });
});
