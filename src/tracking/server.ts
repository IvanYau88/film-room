import { cookies } from "next/headers";
import { HttpError } from "@/app/api/_lib";
import { COACH_COOKIE, resolveTrackingConfig, verifySessionToken, type TrackingConfig } from "./coach";

export function trackingConfig(): TrackingConfig {
  return resolveTrackingConfig(process.env);
}

/** Whether this request comes from the signed-in coach (always false while tracking is off). */
export async function isCoach(config: TrackingConfig = trackingConfig()): Promise<boolean> {
  if (!config.enabled || !config.passcode) return false;
  const token = (await cookies()).get(COACH_COOKIE)?.value;
  return verifySessionToken(token, config.passcode);
}

/** For tracking routes: 404 while tracking is off (players should not learn it exists), 401 without a session. */
export async function requireCoach(): Promise<TrackingConfig> {
  const config = trackingConfig();
  if (!config.enabled) throw new HttpError(404, "Not found");
  if (!(await isCoach(config))) throw new HttpError(401, "Coach sign-in required");
  return config;
}
