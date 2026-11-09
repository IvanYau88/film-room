/**
 * Team login settings, read from the environment (README "Team login").
 *
 * - Sign-in is an emailed one-time code from Supabase Auth (`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`),
 *   called only from the server. The session is then the app's own signed cookie (`AUTH_SECRET`).
 * - Coaches are the emails in `COACH_EMAILS`; players are the emails the coach sets on the roster.
 * - Without Supabase, outside production, a development sign-in lets you pick the coach or any player.
 *   It never turns on in production, where a missing setting keeps everyone signed out.
 */

export interface AuthConfig {
  /** Signs session cookies; null when unusable, which keeps everyone signed out. */
  secret: string | null;
  supabase: { url: string; key: string } | null;
  /** Lowercased. */
  coachEmails: ReadonlySet<string>;
  /** "Sign in as" buttons instead of email codes: local development without Supabase only. */
  devSignIn: boolean;
  /** Secure cookies (HTTPS only) in production. */
  production: boolean;
  /** What stops sign-in from working, for the sign-in page to show. */
  problems: string[];
}

/** Signs sessions when `AUTH_SECRET` is unset, only with the development sign-in (never with Supabase or in production). */
const DEV_SECRET = "film-room-development-only-secret-not-for-production";
export const MIN_SECRET_LENGTH = 32;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** A plausible single address: no spaces, one "@", a dot in the domain. Supabase has the final say. */
export function looksLikeEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
}

export function resolveAuthConfig(env: Record<string, string | undefined>): AuthConfig {
  const production = env.NODE_ENV === "production";
  const problems: string[] = [];

  const url = env.SUPABASE_URL?.trim().replace(/\/+$/, "") || null;
  const key = env.SUPABASE_PUBLISHABLE_KEY?.trim() || null;
  if (Boolean(url) !== Boolean(key)) problems.push("Set both SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY.");
  const supabase = url && key ? { url, key } : null;
  const devSignIn = !production && !supabase;
  if (production && !supabase) problems.push("Sign-in is not set up: SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY are missing.");

  const rawSecret = env.AUTH_SECRET?.trim() || null;
  let secret: string | null = rawSecret;
  if (rawSecret && rawSecret.length < MIN_SECRET_LENGTH) {
    problems.push(`AUTH_SECRET must be at least ${MIN_SECRET_LENGTH} characters.`);
    secret = null;
  }
  if (!rawSecret) {
    if (devSignIn) secret = DEV_SECRET;
    else problems.push("AUTH_SECRET is not set.");
  }

  const coachEmails = new Set(
    (env.COACH_EMAILS ?? "")
      .split(/[,;\s]+/)
      .map(normalizeEmail)
      .filter(Boolean),
  );
  if (supabase && coachEmails.size === 0) problems.push("COACH_EMAILS is empty, so nobody can sign in as the coach.");

  return { secret, supabase, coachEmails, devSignIn, production, problems };
}

/** A same-site path to return to after signing in; anything else falls back to the home page. */
export function safeNext(next: string | null | undefined): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || /[\\\s\x00-\x1f\x7f]/.test(next)) return "/";
  return next.startsWith("/sign-in") ? "/" : next;
}
