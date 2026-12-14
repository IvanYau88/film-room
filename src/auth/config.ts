/**
 * Team login settings, read from the environment (README "Team login").
 *
 * - Accounts are a username and a password kept in our own database, with an optional email for password
 *   reset links (`src/email/`).
 *   The session is the app's own signed cookie (`AUTH_SECRET`).
 * - An account joins the team as a player through the coach's invite, or as a coach with `COACH_SETUP_CODE`.
 * - Outside production with `AUTH_SECRET` unset, a development sign-in also lets you pick the coach or any
 *   player. It never turns on in production, where a missing secret keeps everyone signed out.
 */

export interface AuthConfig {
  /** Signs session cookies; null when unusable, which keeps everyone signed out. */
  secret: string | null;
  /** Makes the account that enters it a coach; null when unset or too short. */
  coachSetupCode: string | null;
  /** "Sign in as" buttons beside the account forms: local development without `AUTH_SECRET` only. */
  devSignIn: boolean;
  /** Secure cookies (HTTPS only) in production. */
  production: boolean;
  /** What stops sign-in from working, for the sign-in page to show. */
  problems: string[];
}

/** Signs sessions when `AUTH_SECRET` is unset, only with the development sign-in (never in production). */
const DEV_SECRET = "film-room-development-only-secret-not-for-production";
export const MIN_SECRET_LENGTH = 32;
/** The setup code is only throttled, so it must be too long to guess. */
export const MIN_SETUP_CODE_LENGTH = 12;

export function resolveAuthConfig(env: Record<string, string | undefined>): AuthConfig {
  const production = env.NODE_ENV === "production";
  const problems: string[] = [];

  const rawSecret = env.AUTH_SECRET?.trim() || null;
  const devSignIn = !production && !rawSecret;
  let secret: string | null = rawSecret;
  if (rawSecret && rawSecret.length < MIN_SECRET_LENGTH) {
    problems.push(`AUTH_SECRET must be at least ${MIN_SECRET_LENGTH} characters.`);
    secret = null;
  }
  if (!rawSecret) {
    if (devSignIn) secret = DEV_SECRET;
    else problems.push("Sign-in is not set up: AUTH_SECRET is not set.");
  }

  let coachSetupCode = env.COACH_SETUP_CODE?.trim() || null;
  if (coachSetupCode && coachSetupCode.length < MIN_SETUP_CODE_LENGTH) {
    problems.push(`COACH_SETUP_CODE must be at least ${MIN_SETUP_CODE_LENGTH} characters.`);
    coachSetupCode = null;
  }

  return { secret, coachSetupCode, devSignIn, production, problems };
}

/** A same-site path to return to after signing in; anything else falls back to the home page. */
export function safeNext(next: string | null | undefined): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || /[\\\s\x00-\x1f\x7f]/.test(next)) return "/";
  return next.startsWith("/sign-in") ? "/" : next;
}
