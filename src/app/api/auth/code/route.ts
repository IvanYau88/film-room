import { NextResponse } from "next/server";
import { z } from "zod";
import { looksLikeEmail, normalizeEmail } from "@/auth/config";
import { allowCodeRequest } from "@/auth/rate-limit";
import { authConfig, clientIp, emailCodeProvider } from "@/auth/server";
import { isTeamEmail } from "@/auth/viewer";
import { getRepo } from "@/db";
import { HttpError, parseBody, route } from "../../_lib";
import { withEmailCodes } from "../_codes";

const bodySchema = z.object({ email: z.string().max(254) });

/** Public: email a one-time sign-in code, only to an address on the team. */
export const POST = route(async (req: Request) => {
  const config = authConfig();
  const email = normalizeEmail((await parseBody(req, bodySchema)).email);
  if (!looksLikeEmail(email)) throw new HttpError(400, "Enter your email address");
  const provider = emailCodeProvider(config);
  const repo = await getRepo();
  if (!(await allowCodeRequest(repo, email, await clientIp()))) {
    throw new HttpError(429, "Too many codes were asked for. Wait a while, then try again.");
  }
  if (!(await isTeamEmail(email, config, repo))) {
    throw new HttpError(403, "That email is not on the team. Ask your coach to add it next to your name on the roster.");
  }
  await withEmailCodes(() => provider.sendCode(email));
  return NextResponse.json({ sent: true });
});
