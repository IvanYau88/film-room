import { createMockMailer } from "./mock";
import { createResendMailer } from "./resend";
import type { Env, Mailer } from "./types";

export type { Email, Mailer } from "./types";
export { lastMockEmail } from "./mock";

/**
 * Email settings, read from the environment (README "Email"). Adding a provider means a file that returns
 * a Mailer and one case in `createMailer`.
 */
export interface EmailConfig {
  provider: "resend" | "mock" | null;
  /**
   * Whether an email sent now reaches its inbox (or, in development, the server log). False in production
   * with no real provider: the app then offers nothing that promises an email.
   */
  ready: boolean;
  /** The site's address for links in emails: never taken from a request, whose Host anyone can forge. */
  appUrl: string | null;
  /** The mock in local development, read from the server log and by the end-to-end run. */
  mock: boolean;
}

function siteUrl(env: Env, production: boolean): string | null {
  const raw = env.APP_URL?.trim() || (production && env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : "");
  if (!raw) return production ? null : `http://localhost:${env.PORT || 3000}`;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || (!production && url.protocol === "http:") ? url.origin : null;
  } catch {
    return null;
  }
}

export function resolveEmailConfig(env: Env): EmailConfig {
  const production = env.NODE_ENV === "production";
  const raw = (env.EMAIL_PROVIDER || (env.RESEND_API_KEY ? "resend" : "mock")).trim().toLowerCase();
  const provider = raw === "resend" || raw === "mock" ? raw : null;
  const appUrl = siteUrl(env, production);
  const ready =
    appUrl !== null &&
    (provider === "resend" ? Boolean(env.RESEND_API_KEY?.trim() && env.EMAIL_FROM?.trim()) : provider === "mock" && !production);
  return { provider, ready, appUrl, mock: provider === "mock" && !production };
}

export function emailConfig(): EmailConfig {
  return resolveEmailConfig(process.env);
}

/** The mailer for `env`; null when nothing can send (check `EmailConfig.ready` first). */
export function createMailer(env: Env = process.env): Mailer | null {
  const config = resolveEmailConfig(env);
  if (!config.ready) return null;
  return config.provider === "resend" ? createResendMailer(env.RESEND_API_KEY!.trim(), env.EMAIL_FROM!.trim()) : createMockMailer();
}
