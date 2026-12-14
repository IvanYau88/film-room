import type { Email, Mailer } from "./types";

const ENDPOINT = "https://api.resend.com/emails";

/** Resend's HTTP API (EMAIL_PROVIDER=resend), through fetch: no SDK to keep in step. */
export function createResendMailer(apiKey: string, from: string, fetchImpl: typeof fetch = fetch): Mailer {
  return {
    provider: "resend",
    async send(email: Email) {
      const res = await fetchImpl(ENDPOINT, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from, to: [email.to], subject: email.subject, text: email.text }),
      });
      if (!res.ok) {
        // The body says why (an unverified sender, a quota); it never echoes the key.
        const detail = (await res.text().catch(() => "")).slice(0, 500);
        throw new Error(`Resend refused the email (${res.status}): ${detail}`);
      }
    },
  };
}
