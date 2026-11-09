import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { HttpError } from "@/app/api/_lib";
import { getRepo } from "@/db";
import { resolveAuthConfig, type AuthConfig } from "./config";
import { supabaseEmailCodes, type EmailCodeProvider } from "./email-codes";
import { createSessionToken, readSessionToken, SESSION_COOKIE, SESSION_DAYS, type SessionSubject } from "./session";
import { resolveViewer, type Viewer } from "./viewer";

/**
 * Access checks for route handlers and pages. Every API route and page calls one of these first; the
 * route-access test (`src/app/access.test.ts`) holds every route and page to it.
 */

export function authConfig(): AuthConfig {
  return resolveAuthConfig(process.env);
}

/** The signed-in viewer, or null (no session, a bad or expired one, or no longer on the team). */
export async function getViewer(config: AuthConfig = authConfig()): Promise<Viewer | null> {
  if (!config.secret) return null;
  const subject = readSessionToken((await cookies()).get(SESSION_COOKIE)?.value, config.secret);
  if (!subject) return null;
  return resolveViewer(subject, config, await getRepo());
}

/** API: any signed-in team member (401 otherwise). */
export async function requireSignedIn(): Promise<Viewer> {
  const viewer = await getViewer();
  if (!viewer) throw new HttpError(401, "Sign in first");
  return viewer;
}

/** API: the coach only (401 signed out, 403 for a player). */
export async function coachOnly(): Promise<Viewer & { role: "coach" }> {
  const viewer = await requireSignedIn();
  if (viewer.role !== "coach") throw new HttpError(403, "Only the coach can do that");
  return viewer;
}

function signInPath(next: string): string {
  return `/sign-in?next=${encodeURIComponent(next)}`;
}

/** Page: any signed-in team member; others go to the sign-in page and come back to `next`. */
export async function pageViewer(next: string): Promise<Viewer> {
  const viewer = await getViewer();
  if (!viewer) redirect(signInPath(next));
  return viewer;
}

/** Page: the coach only. A player is sent to their own page; the page itself never renders for them. */
export async function coachPage(next: string): Promise<Viewer & { role: "coach" }> {
  const viewer = await pageViewer(next);
  if (viewer.role !== "coach") redirect(`/players/${viewer.player.slug}`);
  return viewer;
}

export function emailCodeProvider(config: AuthConfig): EmailCodeProvider {
  if (!config.supabase) throw new HttpError(503, "Email sign-in is not set up on this server");
  return supabaseEmailCodes(config.supabase);
}

export async function startSession(subject: SessionSubject, config: AuthConfig): Promise<void> {
  if (!config.secret) throw new HttpError(503, "Sign-in is not set up on this server");
  (await cookies()).set(SESSION_COOKIE, createSessionToken(subject, config.secret), {
    httpOnly: true,
    sameSite: "lax",
    secure: config.production,
    path: "/",
    maxAge: SESSION_DAYS * 24 * 3600,
  });
}

export async function endSession(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
}

/** The client's IP for throttling: Vercel sets `x-forwarded-for` itself, so its first entry is trusted there. */
export async function clientIp(): Promise<string> {
  const h = await headers();
  return h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip")?.trim() || "unknown";
}
