import { NextResponse } from "next/server";
import { endSession } from "@/auth/server";
import { route } from "../../_lib";

/** Public: clear the session and go to the sign-in page (a plain form post, so it works without scripts). */
export const POST = route(async (req: Request) => {
  await endSession();
  return NextResponse.redirect(new URL("/sign-in", req.url), 303);
});
