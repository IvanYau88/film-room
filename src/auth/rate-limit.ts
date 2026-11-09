/**
 * Throttles on sign-in, kept in Postgres (`auth_rate_limits`) so they hold across server instances.
 *
 * Codes are guessable only by brute force, so wrong codes are capped per email and per client IP. Each
 * check is counted before Supabase sees it, so concurrent guesses cannot slip past the cap. Sending
 * codes is capped too, so nobody can spend the project's email quota or flood a player's inbox. The IP
 * limits are loose enough for a whole team signing in on one network at once.
 */

export interface RateLimitStore {
  rateLimitHit(key: string, windowSec: number): Promise<number>;
  rateLimitRefund(key: string): Promise<void>;
  rateLimitReset(key: string): Promise<void>;
}

export interface Limit {
  max: number;
  windowSec: number;
}

export const LIMITS = {
  codePerEmail: { max: 5, windowSec: 3600 },
  codePerIp: { max: 40, windowSec: 3600 },
  wrongCodePerEmail: { max: 5, windowSec: 900 },
  wrongCodePerIp: { max: 20, windowSec: 900 },
} satisfies Record<string, Limit>;

const keys = (email: string, ip: string) => ({
  codeEmail: `code:email:${email}`,
  codeIp: `code:ip:${ip}`,
  wrongEmail: `wrong-code:email:${email}`,
  wrongIp: `wrong-code:ip:${ip}`,
});

/** Count a code request; false when the email or IP has asked for too many lately. */
export async function allowCodeRequest(store: RateLimitStore, email: string, ip: string): Promise<boolean> {
  const k = keys(email, ip);
  const [byEmail, byIp] = await Promise.all([
    store.rateLimitHit(k.codeEmail, LIMITS.codePerEmail.windowSec),
    store.rateLimitHit(k.codeIp, LIMITS.codePerIp.windowSec),
  ]);
  return byEmail <= LIMITS.codePerEmail.max && byIp <= LIMITS.codePerIp.max;
}

/**
 * Check a code under the wrong-code caps. The check is counted before it is made, so concurrent guesses
 * cannot slip past the cap; a right code clears the email and gives the IP its check back, and a check
 * that is refused or fails to get an answer (it throws) is taken back. Only a definite wrong answer stays
 * counted.
 */
export async function limitedCodeCheck(
  store: RateLimitStore,
  email: string,
  ip: string,
  check: () => Promise<boolean>,
): Promise<"right" | "wrong" | "blocked"> {
  const k = keys(email, ip);
  const [byEmail, byIp] = await Promise.all([
    store.rateLimitHit(k.wrongEmail, LIMITS.wrongCodePerEmail.windowSec),
    store.rateLimitHit(k.wrongIp, LIMITS.wrongCodePerIp.windowSec),
  ]);
  const takeBack = () => Promise.all([store.rateLimitRefund(k.wrongEmail), store.rateLimitRefund(k.wrongIp)]);
  if (byEmail > LIMITS.wrongCodePerEmail.max || byIp > LIMITS.wrongCodePerIp.max) {
    await takeBack();
    return "blocked";
  }
  let right: boolean;
  try {
    right = await check();
  } catch (error) {
    await takeBack();
    throw error;
  }
  if (!right) return "wrong";
  await Promise.all([store.rateLimitReset(k.wrongEmail), store.rateLimitRefund(k.wrongIp)]);
  return "right";
}
