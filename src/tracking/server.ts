import { HttpError, isUuid } from "@/app/api/_lib";
import { getSignedIn } from "@/auth/server";
import { getRepo } from "@/db";
import { resolveTrackingConfig, type TrackingConfig } from "./config";
import { bearerToken, HELPER_KEY_PREFIX, helperKeyHash, helperTokenMatches } from "./helper-auth";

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

/**
 * For the tracking helper's routes (`/api/tracker-helper/...`), before anything else. The helper on the
 * coach's PC is not signed in: it sends `TRACKER_HELPER_TOKEN`, or a helper key the coach made on the Team
 * page, as a Bearer token, and that opens these routes and no others. A session cookie opens none of them. 404 while tracking or the helper is off
 * (so nothing says the helper exists), 401 for a missing or wrong token. Every call it makes, asking for
 * work or reporting on it, shows the coach it is running.
 */
export async function requireHelper(req: Request): Promise<TrackingConfig & { helperToken: string }> {
  const config = trackingConfig();
  if (!config.enabled || !config.helperToken) throw new HttpError(404, "Not found");
  const authorization = req.headers.get("authorization");
  const repo = await getRepo();
  if (!helperTokenMatches(config.helperToken, authorization)) {
    // Or a helper key the coach made on the Team page (only its hash is stored, so a lookup by hash).
    const given = bearerToken(authorization);
    const keyed = given?.startsWith(HELPER_KEY_PREFIX) && (await repo.useHelperKey(helperKeyHash(given)));
    if (!keyed) throw new HttpError(401, "Missing or wrong helper token");
  }
  await repo.noteHelperSeen();
  return { ...config, helperToken: config.helperToken };
}

/** The claim token the helper sends with every call about a request it holds (`X-Helper-Claim`). */
export const HELPER_CLAIM_HEADER = "x-helper-claim";

/**
 * 409 tells the helper to stop working on a request: the coach cancelled it, it failed, or another helper
 * took it over. A claim that is not even a uuid is the same, since no request has it.
 */
export function helperClaim(req: Request): string {
  const claim = req.headers.get(HELPER_CLAIM_HEADER) ?? "";
  if (!isUuid(claim)) throw new HttpError(409, LOST);
  return claim;
}

const LOST = "This request was cancelled or taken over; stop working on it";
export const lostRequest = () => new HttpError(409, LOST);
