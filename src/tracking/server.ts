import { HttpError } from "@/app/api/_lib";
import { getSignedIn } from "@/auth/server";
import { resolveTrackingConfig, type TrackingConfig } from "./config";

export function trackingConfig(): TrackingConfig {
  return resolveTrackingConfig(process.env);
}

/**
 * For tracking routes, before anything else: 404 while tracking is off, 401 when signed out, and 404 for
 * a player or an account not on the team too, so they do not learn tracking exists.
 */
export async function requireCoach(): Promise<TrackingConfig> {
  const config = trackingConfig();
  if (!config.enabled) throw new HttpError(404, "Not found");
  const signedIn = await getSignedIn();
  if (!signedIn) throw new HttpError(401, "Sign in first");
  if (signedIn.viewer?.role !== "coach") throw new HttpError(404, "Not found");
  return config;
}
