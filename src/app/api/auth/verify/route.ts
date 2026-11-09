import { NextResponse } from "next/server";
import { z } from "zod";
import { normalizeEmail } from "@/auth/config";
import { clearWrongCodes, codeChecksBlocked, recordWrongCode } from "@/auth/rate-limit";
import { authConfig, clientIp, emailCodeProvider, startSession } from "@/auth/server";
import { isTeamEmail } from "@/auth/viewer";
import { getRepo } from "@/db";
import { HttpError, parseBody, route } from "../../_lib";
import { withEmailCodes } from "../_codes";

const bodySchema = z.object({
  email: z.string().max(254),
  code: z
    .string()
    .transform((s) => s.replace(/\s+/g, ""))
    .pipe(z.string().regex(/^\d{6,10}$/, "Enter the code from the email")),
});

/** Public: exchange the emailed code for the app's session cookie. */
export const POST = route(async (req: Request) => {
  const config = authConfig();
  const body = await parseBody(req, bodySchema);
  const email = normalizeEmail(body.email);
  const provider = emailCodeProvider(config);
  const repo = await getRepo();
  const ip = await clientIp();
  if (await codeChecksBlocked(repo, email, ip)) {
    throw new HttpError(429, "Too many wrong codes. Wait 15 minutes, then ask for a new code.");
  }
  if (!(await isTeamEmail(email, config, repo))) {
    throw new HttpError(403, "That email is not on the team. Ask your coach to add it next to your name on the roster.");
  }
  if (!(await withEmailCodes(() => provider.verifyCode(email, body.code)))) {
    await recordWrongCode(repo, email, ip);
    throw new HttpError(400, "That code is wrong or has expired. Use the newest email, or ask for a new code.");
  }
  await clearWrongCodes(repo, email);
  await startSession({ kind: "email", email }, config);
  return NextResponse.json({ signedIn: true });
});
