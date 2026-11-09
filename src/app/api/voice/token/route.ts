import { NextResponse } from "next/server";
import { HttpError, route } from "../../_lib";
import { coachOnly } from "@/auth/server";

/**
 * Mints a short-lived Deepgram token so the browser can stream audio straight
 * to Deepgram without ever seeing the real API key.
 */
export const POST = route(async () => {
  await coachOnly();
  const key = process.env.DEEPGRAM_API_KEY;
  if (!key) throw new HttpError(503, "DEEPGRAM_API_KEY is not set. Add it to your environment to use voice tagging.");

  const res = await fetch("https://api.deepgram.com/v1/auth/grant", {
    method: "POST",
    headers: { Authorization: `Token ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ttl_seconds: 60 }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new HttpError(502, `Deepgram refused to issue a token (${res.status}). Check DEEPGRAM_API_KEY.`);
  const data = (await res.json()) as { access_token?: string };
  if (!data.access_token) throw new HttpError(502, "Deepgram returned no token");
  return NextResponse.json({ token: data.access_token });
});
