import { NextResponse } from "next/server";
import { HttpError, route } from "../../_lib";
import { coachOnly } from "@/auth/server";

const UNAVAILABLE = "Deepgram is not available right now. Pick In-browser Whisper under Speech recognition, or type your notes.";

/**
 * Mints a short-lived Deepgram token so the browser can stream audio straight
 * to Deepgram without ever seeing the real API key.
 */
export const POST = route(async () => {
  await coachOnly();
  const key = process.env.DEEPGRAM_API_KEY;
  if (!key) throw new HttpError(503, UNAVAILABLE);

  const res = await fetch("https://api.deepgram.com/v1/auth/grant", {
    method: "POST",
    headers: { Authorization: `Token ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ttl_seconds: 60 }),
    signal: AbortSignal.timeout(8000),
  });
  const data = (await res.json().catch(() => ({}))) as { access_token?: string };
  if (!res.ok || !data.access_token) {
    console.error(`Deepgram issued no token (${res.status}). Check DEEPGRAM_API_KEY.`);
    throw new HttpError(502, UNAVAILABLE);
  }
  return NextResponse.json({ token: data.access_token });
});
