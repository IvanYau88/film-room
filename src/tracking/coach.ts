import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Coach-only access to tracking, until the app has team login.
 *
 * Tracking is on only when `TRACKING_ENABLED=true` and `COACH_PASSCODE` is set. The coach exchanges the
 * passcode for a signed HttpOnly cookie; every tracking route and the overlay check it. Players never see
 * tracking or position data: their pages do not read any of it.
 *
 * The cookie is `<expiry>.<hmac>`, signed with the passcode itself, so changing the passcode signs every
 * coach out.
 */

export const COACH_COOKIE = "film_room_coach";
export const COACH_SESSION_DAYS = 30;

export interface TrackingConfig {
  enabled: boolean;
  passcode: string | null;
  /** Tracker service for importing results by job id; optional. */
  trackerUrl: string | null;
  trackerToken: string | null;
}

export function resolveTrackingConfig(env: Record<string, string | undefined>): TrackingConfig {
  const passcode = env.COACH_PASSCODE?.trim() || null;
  return {
    enabled: env.TRACKING_ENABLED?.trim().toLowerCase() === "true" && passcode !== null,
    passcode,
    trackerUrl: env.TRACKER_URL?.trim().replace(/\/+$/, "") || null,
    trackerToken: env.TRACKER_API_TOKEN?.trim() || null,
  };
}

function sign(passcode: string, expiry: number): string {
  return createHmac("sha256", passcode).update(`film-room-coach:${expiry}`).digest("base64url");
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function passcodeMatches(given: string, passcode: string): boolean {
  // Compare digests so the check takes the same time whatever the lengths.
  const h = (s: string) => createHmac("sha256", "film-room-passcode").update(s).digest("hex");
  return safeEqual(h(given.trim()), h(passcode));
}

export function createSessionToken(passcode: string, nowMs: number = Date.now()): string {
  const expiry = Math.floor(nowMs / 1000) + COACH_SESSION_DAYS * 24 * 3600;
  return `${expiry}.${sign(passcode, expiry)}`;
}

export function verifySessionToken(token: string | undefined, passcode: string, nowMs: number = Date.now()): boolean {
  if (!token) return false;
  const [expiryText, mac, extra] = token.split(".");
  if (!expiryText || !mac || extra !== undefined || !/^\d+$/.test(expiryText)) return false;
  const expiry = Number(expiryText);
  if (expiry * 1000 <= nowMs) return false;
  return safeEqual(mac, sign(passcode, expiry));
}
