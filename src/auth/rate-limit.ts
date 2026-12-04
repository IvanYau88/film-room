/**
 * Throttles on sign-in and sign-up, kept in Postgres (`auth_rate_limits`) so they hold across server
 * instances.
 *
 * Passwords and team codes are guessable only by brute force, so wrong ones are capped per username from one
 * IP, per username from everywhere (much looser) and per client IP. The tight cap is per username and IP so a
 * stranger guessing at the coach's username locks out only themselves, not the coach; the loose per-username cap
 * still bounds guessing spread over many networks. Each check is counted before it is made, so concurrent guesses cannot slip past the cap.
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
  wrongPasswordPerAccountIp: { max: 5, windowSec: 900 },
  wrongPasswordPerAccount: { max: 50, windowSec: 900 },
  wrongPasswordPerIp: { max: 20, windowSec: 900 },
  wrongCodePerAccountIp: { max: 5, windowSec: 900 },
  wrongCodePerAccount: { max: 50, windowSec: 900 },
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

const CAPS: Record<Secret, { accountIp: Limit; account: Limit; ip: Limit }> = {
  password: { accountIp: LIMITS.wrongPasswordPerAccountIp, account: LIMITS.wrongPasswordPerAccount, ip: LIMITS.wrongPasswordPerIp },
  code: { accountIp: LIMITS.wrongCodePerAccountIp, account: LIMITS.wrongCodePerAccount, ip: LIMITS.wrongCodePerIp },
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
  const k = {
    accountIp: `wrong-${secret}:username-ip:${username}:${ip}`,
    account: `wrong-${secret}:username:${username}`,
    ip: `wrong-${secret}:ip:${ip}`,
  };
  const [byAccountIp, byAccount, byIp] = await Promise.all([
    store.rateLimitHit(k.accountIp, caps.accountIp.windowSec),
    store.rateLimitHit(k.account, caps.account.windowSec),
    store.rateLimitHit(k.ip, caps.ip.windowSec),
  ]);
  const takeBack = () => Promise.all([store.rateLimitRefund(k.accountIp), store.rateLimitRefund(k.account), store.rateLimitRefund(k.ip)]);
  if (byAccountIp > caps.accountIp.max || byAccount > caps.account.max || byIp > caps.ip.max) {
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
  await Promise.all([store.rateLimitReset(k.accountIp), store.rateLimitReset(k.account), store.rateLimitRefund(k.ip)]);
  return "right";
}
