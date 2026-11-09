import { createSessionToken, accountSession } from "@/auth/session";
import type { Account, AccountRole } from "@/auth/viewer";
import type { Repo } from "@/db/repo";

/** An account on the team as `role` (or waiting, with null), linked to `playerId` for a player; no password signs in to it. */
export async function makeAccount(repo: Repo, username: string, role: AccountRole | null, playerId?: string): Promise<Account> {
  const account = await repo.createAccount({ username, passwordHash: "not-a-hash", role });
  if (!account) throw new Error(`username ${username} is taken`);
  return playerId ? (await repo.linkAccount(account.id, playerId))! : account;
}

/** A session cookie value for `account` at its current session version. */
export function sessionToken(account: Account, secret: string): string {
  return createSessionToken(accountSession(account), secret);
}
