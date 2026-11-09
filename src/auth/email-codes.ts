/**
 * Emailed one-time sign-in codes. Production uses Supabase Auth; tests pass a fake.
 *
 * Supabase is called from the server only, with the project's publishable key, so the browser never
 * talks to Supabase and the key stays out of client code. The Supabase session that a successful
 * verification returns is not kept: it is signed out straight away and the app sets its own cookie.
 */

export interface EmailCodeProvider {
  /** Emails a code to `email`, creating the Supabase user the first time. */
  sendCode(email: string): Promise<void>;
  /** Whether `code` is the current code for `email`. */
  verifyCode(email: string, code: string): Promise<boolean>;
}

export class EmailCodeError extends Error {
  constructor(
    readonly kind: "rate_limited" | "unavailable",
    message: string,
  ) {
    super(message);
  }
}

type Fetch = typeof fetch;

const TIMEOUT_MS = 10_000;

async function errorCode(res: Response): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as { error_code?: string; code?: string | number; msg?: string };
  return String(body.error_code ?? body.code ?? body.msg ?? res.status);
}

/** Supabase Auth's REST API (`/auth/v1/otp`, `/auth/v1/verify`, `/auth/v1/logout`). */
export function supabaseEmailCodes(config: { url: string; key: string }, fetchImpl: Fetch = fetch): EmailCodeProvider {
  const call = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetchImpl(`${config.url}/auth/v1/${path}`, {
      method: "POST",
      headers: { apikey: config.key, "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

  return {
    async sendCode(email) {
      const res = await call("otp", { email, create_user: true });
      if (res.ok) return;
      const code = await errorCode(res);
      if (res.status === 429) {
        throw new EmailCodeError("rate_limited", "Too many codes were sent just now. Wait a minute and try again.");
      }
      console.error(`[film-room] Supabase refused to send a sign-in code (${res.status} ${code})`);
      throw new EmailCodeError("unavailable", "The sign-in email could not be sent. Ask your coach to check the Supabase email settings.");
    },

    async verifyCode(email, token) {
      const res = await call("verify", { type: "email", email, token });
      if (res.status === 429) throw new EmailCodeError("rate_limited", "Too many sign-in attempts just now. Wait a few minutes and try again.");
      if (res.status >= 500) {
        console.error(`[film-room] Supabase could not verify a sign-in code (${res.status} ${await errorCode(res)})`);
        throw new EmailCodeError("unavailable", "Sign-in is not working right now. Try again in a minute.");
      }
      if (!res.ok) return false;
      const session = (await res.json().catch(() => null)) as { access_token?: string; user?: { email?: string } } | null;
      if (session?.user?.email?.toLowerCase() !== email) return false;
      if (session.access_token) {
        // Best effort: end the Supabase session at once; the app never uses it.
        await call("logout?scope=local", {}, { Authorization: `Bearer ${session.access_token}` }).catch(() => undefined);
      }
      return true;
    },
  };
}
