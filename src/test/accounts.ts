import { createSessionToken, accountSession } from "@/auth/session";
import type { Account, AccountRole } from "@/auth/viewer";
import type { Repo } from "@/db/repo";

/**
 * An account on the team as `role` (or waiting, with null; "admin" is a coach who is an admin), linked to
 * `playerId` for a player; no password signs in to it.
 */
export async function makeAccount(repo: Repo, username: string, role: AccountRole | "admin" | null, playerId?: string): Promise<Account> {
  const account = await repo.createAccount({ username, passwordHash: "not-a-hash", role: role === "admin" ? "coach" : role });
  if (!account) throw new Error(`username ${username} is taken`);
  if (role === "admin") return (await repo.setAdmin(account.id, true))!;
  return playerId ? (await repo.linkAccount(account.id, playerId))! : account;
}

/** A session cookie value for `account` at its current session version. */
export function sessionToken(account: Account, secret: string): string {
  return createSessionToken(accountSession(account), secret);
}
