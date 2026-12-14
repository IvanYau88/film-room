import type { Email, Mailer } from "./types";

/**
 * Development and end-to-end stand-in (EMAIL_PROVIDER=mock): the email goes to the server log, where a
 * developer copies the link from, and the last one stays in memory for the tests. On globalThis because
 * `next dev` may load this module once per route, and the test reads it through another route.
 */
const box = globalThis as unknown as { __filmRoomLastEmail?: Email };

export function createMockMailer(): Mailer {
  return {
    provider: "mock",
    async send(email: Email) {
      box.__filmRoomLastEmail = { ...email };
      console.info(`[email] to ${email.to}: ${email.subject}\n${email.text}`);
    },
  };
}

export function lastMockEmail(): Email | null {
  return box.__filmRoomLastEmail ?? null;
}
