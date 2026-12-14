import { NextResponse } from "next/server";
import { z } from "zod";
import { readEmailToken } from "@/auth/email";
import { authConfig } from "@/auth/server";
import { getRepo } from "@/db";
import { HttpError, parseBody, route } from "../../_lib";
import { requireSecret } from "../_accounts";

const bodySchema = z.object({ token: z.string().max(1024) });

/**
 * Public, with the emailed confirmation link: confirm the account's email, so reset links can go to it. A
 * button on the page calls this, not the link itself, so a mail scanner opening links confirms nothing.
 */
export const POST = route(async (req: Request) => {
  const config = authConfig();
  requireSecret(config);
  const { token } = await parseBody(req, bodySchema);
  const link = readEmailToken(token, config.secret!);
  if (!link) throw new HttpError(400, "This link has expired. Save your email on your account page again to get a new one.");
  const outcome = await (await getRepo()).confirmEmail(link.accountId, link.email);
  if (outcome === "changed") throw new HttpError(400, "This link is for an email the account no longer uses.");
  if (outcome === "taken") throw new HttpError(409, "This email is already confirmed on another account.");
  return NextResponse.json({ confirmed: true, email: link.email });
});
