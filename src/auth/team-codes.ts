import { createHash, timingSafeEqual } from "node:crypto";
import { normalizeInviteCode } from "./code-format";
import { randomCode } from "./passwords";

/**
 * The codes that put an account on the team (README "Team login"):
 *
 * - the team invite, which the coach creates and turns off on the Team page, makes it a player;
 * - `COACH_SETUP_CODE` from the environment makes it a coach.
 *
 * Both are typed in the same place (or arrive in an invite link), and wrong ones are throttled together.
 */

/** 12 characters from a 31-letter alphabet: about 59 bits, far beyond guessing even without throttling. */
export const INVITE_LENGTH = 12;

export function newInviteCode(): string {
  return randomCode(INVITE_LENGTH);
}

/** Equal-time comparison of two strings of any length. */
function sameSecret(a: string, b: string): boolean {
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(a), digest(b));
}

/** Whether `entered` is the current invite (the join page; never the setup code, which is only checked throttled). */
export function isInviteCode(entered: string, invite: string | null): boolean {
  return invite !== null && sameSecret(normalizeInviteCode(entered), invite);
}

/** The role a code gives: the coach setup code first, then the current invite; null for neither. */
export function roleForCode(entered: string, invite: string | null, coachSetupCode: string | null): "coach" | "player" | null {
  const typed = entered.trim();
  if (!typed) return null;
  if (coachSetupCode && sameSecret(typed, coachSetupCode)) return "coach";
  if (isInviteCode(typed, invite)) return "player";
  return null;
}
