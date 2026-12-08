import { randomBytes, randomInt, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";
import { groupsOfFour } from "./code-format";

/**
 * Usernames and passwords (README "Team login").
 *
 * Passwords are hashed with scrypt from Node's own crypto (no native add-on to build on Vercel), at OWASP's
 * recommended cost (N = 2^16, r = 8, p = 2: about 64 MiB and a few hundred milliseconds per hash). The
 * cost is stored in each hash, so it can be raised later without breaking existing passwords.
 */

export const USERNAME_MIN = 3;
export const USERNAME_MAX = 254;
export const PASSWORD_MIN = 8;
/** Long enough for any passphrase or password manager; short enough that hashing stays cheap. */
export const PASSWORD_MAX = 200;

/** Usernames are case-insensitive: stored and compared lowercased. */
export function normalizeUsername(username: string): string {
  return username.trim().toLowerCase();
}

/** Why a (normalized) username is not allowed, or null. An email address is a valid username. */
export function usernameProblem(username: string): string | null {
  if (username.length < USERNAME_MIN || username.length > USERNAME_MAX) {
    return `Use ${USERNAME_MIN} to ${USERNAME_MAX} characters for your username`;
  }
  if (!/^[a-z0-9][a-z0-9._@+-]*$/.test(username)) {
    return "Use letters, digits and . _ - @ + in your username, starting with a letter or digit";
  }
  return null;
}

export function passwordProblem(password: string): string | null {
  if (password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters for your password`;
  if (password.length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters for your password`;
  return null;
}

/** The cost every real password is hashed at. */
export const PASSWORD_COST = { ln: 16, r: 8, p: 2 };
/**
 * Under Vitest only: a cheap cost, so tests that sign up and sign in a dozen times stay well inside their
 * time limit on a busy runner (each real hash takes a few hundred milliseconds). Verifying reads the cost
 * stored in the hash, so nothing else changes; `passwords.test.ts` checks the real cost.
 */
const TEST_COST = { ln: 10, r: 8, p: 1 };
const COST = process.env.VITEST === "true" ? TEST_COST : PASSWORD_COST;
const KEY_BYTES = 32;
const SALT_BYTES = 16;

function derive(text: string, salt: Buffer, ln: number, r: number, p: number): Promise<Buffer> {
  const N = 2 ** ln;
  const options: ScryptOptions = { N, r, p, maxmem: 256 * N * r + 1024 * 1024 };
  return new Promise((resolve, reject) =>
    scrypt(text.normalize("NFKC"), salt, KEY_BYTES, options, (error, key) => (error ? reject(error) : resolve(key))),
  );
}

/** `$scrypt$ln=16,r=8,p=2$<salt>$<key>`, base64url. */
export async function hashPassword(password: string, cost = COST): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(password, salt, cost.ln, cost.r, cost.p);
  return `$scrypt$ln=${cost.ln},r=${cost.r},p=${cost.p}$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

const HASH_FORMAT = /^\$scrypt\$ln=(\d{1,2}),r=(\d{1,2}),p=(\d{1,2})\$([\w-]+)\$([\w-]+)$/;

/** Whether `password` matches `hash`. A malformed hash never matches. */
export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  const m = HASH_FORMAT.exec(hash);
  if (!m) return false;
  const [ln, r, p] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (ln < 10 || ln > 20 || r < 1 || p < 1) return false;
  const expected = Buffer.from(m[5]!, "base64url");
  const key = await derive(password, Buffer.from(m[4]!, "base64url"), ln, r, p);
  return key.length === expected.length && timingSafeEqual(key, expected);
}

let dummyHash: Promise<string> | null = null;

/**
 * Check a password for a username that may not exist. An unknown username costs the same hash as a known
 * one and then fails, so the time taken does not tell anyone which usernames exist.
 */
export async function verifyAccountPassword(password: string, hash: string | null): Promise<boolean> {
  if (hash) return verifyPassword(password, hash);
  dummyHash ??= hashPassword(randomBytes(16).toString("hex"));
  await verifyPassword(password, await dummyHash);
  return false;
}

/** No 0/O, 1/I/L: easy to read out or copy from a phone. */
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

export function randomCode(length: number): string {
  return Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
}

/** A password from the coach's reset: 12 characters (about 59 bits), shown in groups of four. */
export function temporaryPassword(): string {
  return groupsOfFour(randomCode(12));
}
