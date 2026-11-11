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
  /**
   * The tracking helper's token (README "Player tracking"): the helper on the coach's PC claims requests
   * and delivers results with it, and nothing else does. Null when unset or too short, which turns the
   * helper off (no "Track this film" button, helper routes answer 404).
   */
  helperToken: string | null;
  /** What is wrong with the helper settings, for the review screen to show the coach. */
  helperProblem: string | null;
}

/** The helper token is only compared, never throttled, so it must be too long to guess. */
export const MIN_HELPER_TOKEN_LENGTH = 32;

export function resolveTrackingConfig(env: Record<string, string | undefined>): TrackingConfig {
  const rawHelperToken = env.TRACKER_HELPER_TOKEN?.trim() || null;
  const tooShort = rawHelperToken !== null && rawHelperToken.length < MIN_HELPER_TOKEN_LENGTH;
  return {
    enabled: env.TRACKING_ENABLED?.trim().toLowerCase() === "true",
    trackerUrl: env.TRACKER_URL?.trim().replace(/\/+$/, "") || null,
    trackerToken: env.TRACKER_API_TOKEN?.trim() || null,
    helperToken: tooShort ? null : rawHelperToken,
    helperProblem: tooShort ? `TRACKER_HELPER_TOKEN must be at least ${MIN_HELPER_TOKEN_LENGTH} characters.` : null,
  };
}
