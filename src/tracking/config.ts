/**
 * Tracking settings. Tracking is coach-only and off by default: on only with `TRACKING_ENABLED=true`.
 * Who the coach is comes from team login (`src/auth/`); every tracking route checks it
 * (`requireCoach` in `./server.ts`), and no player page reads tracking or position data.
 */

export interface TrackingConfig {
  enabled: boolean;
  /** Tracker service for importing results by job id; optional. */
  trackerUrl: string | null;
  trackerToken: string | null;
}

export function resolveTrackingConfig(env: Record<string, string | undefined>): TrackingConfig {
  return {
    enabled: env.TRACKING_ENABLED?.trim().toLowerCase() === "true",
    trackerUrl: env.TRACKER_URL?.trim().replace(/\/+$/, "") || null,
    trackerToken: env.TRACKER_API_TOKEN?.trim() || null,
  };
}
