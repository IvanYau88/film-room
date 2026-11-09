/** Invite code and temporary password formatting, safe to import from browser code (no Node APIs). */

/** What someone typed, as stored: no spaces or dashes, upper case. */
export function normalizeInviteCode(input: string): string {
  return input.replace(/[\s-]+/g, "").toUpperCase();
}

/** `ABCD-EFGH-JKMN`, for showing and typing. */
export function groupsOfFour(code: string): string {
  return code.replace(/(.{4})(?=.)/g, "$1-");
}
