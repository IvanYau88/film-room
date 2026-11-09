/**
 * Throttles on sign-in and sign-up, kept in Postgres (`auth_rate_limits`) so they hold across server
 * instances.
 *
 * Passwords and team codes are guessable only by brute force, so wrong ones are capped per username and
 * per client IP. Each check is counted before it is made, so concurrent guesses cannot slip past the cap.
 * Creating accounts is capped too, so nobody can fill the database or probe usernames in bulk. The IP
 * limits are loose enough for a whole team signing up at one practice on one network.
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
  signUpPerUsername: { max: 5, windowSec: 3600 },
  signUpPerIp: { max: 40, windowSec: 3600 },
  wrongPasswordPerAccount: { max: 5, windowSec: 900 },
  wrongPasswordPerIp: { max: 20, windowSec: 900 },
  wrongCodePerAccount: { max: 5, windowSec: 900 },
  wrongCodePerIp: { max: 20, windowSec: 900 },
} satisfies Record<string, Limit>;

/** Count a sign-up attempt; false when the username or IP has tried too many lately. */
export async function allowSignUp(store: RateLimitStore, username: string, ip: string): Promise<boolean> {
  const [byUsername, byIp] = await Promise.all([
    store.rateLimitHit(`sign-up:username:${username}`, LIMITS.signUpPerUsername.windowSec),
    store.rateLimitHit(`sign-up:ip:${ip}`, LIMITS.signUpPerIp.windowSec),
  ]);
  return byUsername <= LIMITS.signUpPerUsername.max && byIp <= LIMITS.signUpPerIp.max;
}

export type Checked = "right" | "wrong" | "blocked";

/** What is being checked: passwords and team codes are counted separately. */
export type Secret = "password" | "code";

const CAPS: Record<Secret, { account: Limit; ip: Limit }> = {
  password: { account: LIMITS.wrongPasswordPerAccount, ip: LIMITS.wrongPasswordPerIp },
  code: { account: LIMITS.wrongCodePerAccount, ip: LIMITS.wrongCodePerIp },
};

/**
 * Check a password or team code under the wrong-guess caps, per username and per IP. The check is
 * counted before it is made, so concurrent guesses cannot slip past the cap; a right answer clears the
 * username and gives the IP its check back, and a check that is refused or fails to get an answer (it
 * throws) is taken back. Only a definite wrong answer stays counted.
 */
export async function limitedCheck(
  store: RateLimitStore,
  secret: Secret,
  username: string,
  ip: string,
  check: () => Promise<boolean>,
): Promise<Checked> {
  const caps = CAPS[secret];
  const k = { account: `wrong-${secret}:username:${username}`, ip: `wrong-${secret}:ip:${ip}` };
  const [byAccount, byIp] = await Promise.all([
    store.rateLimitHit(k.account, caps.account.windowSec),
    store.rateLimitHit(k.ip, caps.ip.windowSec),
  ]);
  const takeBack = () => Promise.all([store.rateLimitRefund(k.account), store.rateLimitRefund(k.ip)]);
  if (byAccount > caps.account.max || byIp > caps.ip.max) {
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
  await Promise.all([store.rateLimitReset(k.account), store.rateLimitRefund(k.ip)]);
  return "right";
}
