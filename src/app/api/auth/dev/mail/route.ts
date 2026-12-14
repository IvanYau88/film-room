import { NextResponse } from "next/server";
import { authConfig } from "@/auth/server";
import { emailConfig, lastMockEmail } from "@/email";
import { HttpError, route } from "../../../_lib";

/**
 * Local development with the mock mailer only: the last email "sent", so the end-to-end run can follow its
 * link. 404 everywhere else, and always in production.
 */
export const GET = route(async () => {
  if (!authConfig().devSignIn || !emailConfig().mock) throw new HttpError(404, "Not found");
  const email = lastMockEmail();
  if (!email) throw new HttpError(404, "No email yet");
  return NextResponse.json(email);
});
