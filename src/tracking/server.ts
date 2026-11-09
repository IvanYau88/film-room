import { HttpError } from "@/app/api/_lib";
import { getViewer } from "@/auth/server";
import { resolveTrackingConfig, type TrackingConfig } from "./config";

export function trackingConfig(): TrackingConfig {
  return resolveTrackingConfig(process.env);
}

/**
 * For tracking routes, before anything else: 404 while tracking is off, 401 when signed out, and 404 for
 * a player too, so players do not learn tracking exists.
 */
export async function requireCoach(): Promise<TrackingConfig> {
  const config = trackingConfig();
  if (!config.enabled) throw new HttpError(404, "Not found");
  const viewer = await getViewer();
  if (!viewer) throw new HttpError(401, "Sign in first");
  if (viewer.role !== "coach") throw new HttpError(404, "Not found");
  return config;
}
