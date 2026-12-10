import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { HttpError } from "@/app/api/_lib";
import { getRepo } from "@/db";
import { resolveAuthConfig, type AuthConfig } from "./config";
import { createSessionToken, readSessionToken, SESSION_COOKIE, SESSION_DAYS, type SessionSubject } from "./session";
import { resolveSession, type Account, type SignedIn, type Viewer } from "./viewer";

/**
 * Access checks for route handlers and pages. Every API route and page calls one of these first; the
 * route-access test (`src/app/access.test.ts`) holds every route and page to it.
 */

export function authConfig(): AuthConfig {
  return resolveAuthConfig(process.env);
}

/**
 * Set while an admin looks at the app as a coach sees it. Not signed: it can only take rights away, and
 * it changes nothing for anyone who is not an admin.
 */
export const VIEW_COOKIE = "film_room_view";

/** Whoever holds a valid session, on the team or still waiting; null when signed out. */
export async function getSignedIn(config: AuthConfig = authConfig()): Promise<SignedIn | null> {
  if (!config.secret) return null;
  const jar = await cookies();
  const subject = readSessionToken(jar.get(SESSION_COOKIE)?.value, config.secret);
  if (!subject) return null;
  return resolveSession(subject, config, await getRepo(), { asCoach: jar.get(VIEW_COOKIE)?.value === "coach" });
}

/** The signed-in team member, or null (signed out, a bad or expired session, or not on the team). */
export async function getViewer(config: AuthConfig = authConfig()): Promise<Viewer | null> {
  return (await getSignedIn(config))?.viewer ?? null;
}

/** API: any signed-in account, on the team or not (401 otherwise). Development sign-ins have none. */
export async function requireAccount(): Promise<Account> {
  const signedIn = await getSignedIn();
  if (!signedIn) throw new HttpError(401, "Sign in first");
  if (!signedIn.account) throw new HttpError(400, "The development sign-in has no account");
  return signedIn.account;
}

/** API: any signed-in team member (401 signed out, 403 for an account not on the team yet). */
export async function requireSignedIn(): Promise<Viewer> {
  const signedIn = await getSignedIn();
  if (!signedIn) throw new HttpError(401, "Sign in first");
  if (!signedIn.viewer) throw new HttpError(403, "Your account is not on the team yet");
  return signedIn.viewer;
}

/** API: a coach or an admin (401 signed out, 403 for anyone else). */
export async function coachOnly(): Promise<Viewer & { role: "coach" }> {
  const viewer = await requireSignedIn();
  if (viewer.role !== "coach") throw new HttpError(403, "Only the coach can do that");
  return viewer;
}

/** API: an admin only (401 signed out, 403 for a coach or anyone else). */
export async function adminOnly(): Promise<Viewer & { role: "coach"; admin: true }> {
  const viewer = await coachOnly();
  if (!viewer.admin) throw new HttpError(403, "Only an admin can do that");
  return viewer as Viewer & { role: "coach"; admin: true };
}

function signInPath(next: string): string {
  return `/sign-in?next=${encodeURIComponent(next)}`;
}

/** Page: any signed-in account; others go to the sign-in page and come back to `next`. */
export async function pageSignedIn(next: string): Promise<SignedIn> {
  const signedIn = await getSignedIn();
  if (!signedIn) redirect(signInPath(next));
  return signedIn;
}

/**
 * Page: any signed-in team member. Signed out goes to sign in and back to `next`; an account not on the
 * team goes to the waiting page.
 */
export async function pageViewer(next: string): Promise<Viewer> {
  const signedIn = await pageSignedIn(next);
  if (!signedIn.viewer) redirect("/waiting");
  return signedIn.viewer;
}

/** Page: the coach only. A player is sent to their own page; the page itself never renders for them. */
export async function coachPage(next: string): Promise<Viewer & { role: "coach" }> {
  const viewer = await pageViewer(next);
  if (viewer.role !== "coach") redirect(`/players/${viewer.player.slug}`);
  return viewer;
}

/** Page: an admin only. A coach goes to the films, a player to their own page. */
export async function adminPage(next: string): Promise<Viewer & { role: "coach"; admin: true }> {
  const viewer = await coachPage(next);
  if (!viewer.admin) redirect("/");
  return viewer as Viewer & { role: "coach"; admin: true };
}

/** Where a team member starts: the films for the coach, their own page for a player. */
export function homeFor(viewer: Viewer): string {
  return viewer.role === "coach" ? "/" : `/players/${viewer.player.slug}`;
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
  const jar = await cookies();
  jar.delete(SESSION_COOKIE);
  jar.delete(VIEW_COOKIE);
}

/** The client's IP for throttling: Vercel sets `x-forwarded-for` itself, so its first entry is trusted there. */
export async function clientIp(): Promise<string> {
  const h = await headers();
  return h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip")?.trim() || "unknown";
}
