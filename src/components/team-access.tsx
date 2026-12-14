"use client";

import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore } from "react";
import { groupsOfFour } from "@/auth/code-format";
import { api } from "@/lib/api";
import type { TeamAccount } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Input, NativeSelect } from "@/components/ui/input";

type RosterName = { id: string; name: string };

const noSubscribe = () => () => {};

/** The site's own address, known only in the browser (the server never trusts the Host header for it). */
function useOrigin(): string {
  return useSyncExternalStore(
    noSubscribe,
    () => window.location.origin,
    () => "",
  );
}

/**
 * Coach: the team invite link, and every account on the team. `admin`: the one looking is an admin, who
 * also sets which coaches are admins and is the only one who can reset or remove an admin.
 */
export function TeamAccess({
  invite,
  accounts,
  roster,
  selfId,
  admin,
}: {
  invite: string | null;
  accounts: TeamAccount[];
  roster: RosterName[];
  selfId: string | null;
  admin: boolean;
}) {
  return (
    <section aria-labelledby="team-login-heading" className="mt-10 space-y-6">
      <div>
        <h2 id="team-login-heading" className="text-lg font-semibold tracking-tight">
          Team login
        </h2>
        <p className="mt-1 text-muted-foreground">
          Players make an account with a username and password, using your invite link. Then link each account to their name, and they see their own clips.
        </p>
      </div>
      <InvitePanel invite={invite} />
      <AccountList accounts={accounts} roster={roster} selfId={selfId} admin={admin} />
    </section>
  );
}

function InvitePanel({ invite }: { invite: string | null }) {
  const router = useRouter();
  const origin = useOrigin();
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const link = invite ? `${origin}/join/${invite}` : "";

  async function change(method: "POST" | "DELETE", warning: string | null) {
    if (warning && !confirm(warning)) return;
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      await api("/api/team/invite", { method });
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setError("Could not copy. Select the link and copy it yourself.");
    }
  }

  return (
    <div className="panel rounded-2xl p-4">
      <h3 className="font-medium">Invite link</h3>
      {invite ? (
        <>
          <p className="mt-1 text-sm text-muted-foreground">
            Send this to the team. Anyone with it can join as a player, but sees nothing until you link their account to a name below.
          </p>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <Input className="font-mono" readOnly value={link} aria-label="Invite link" onFocus={(e) => e.currentTarget.select()} />
            <Button type="button" className="shrink-0" onClick={() => void copy()} disabled={!origin}>
              {copied ? "Copied" : "Copy link"}
            </Button>
          </div>
          <p className="mt-2 text-sm text-muted-foreground">
            Or they type the code <span className="font-mono font-medium text-foreground">{groupsOfFour(invite)}</span> when they make their account.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button variant="outline" type="button" disabled={busy} onClick={() => void change("POST", "Make a new invite link? The current link stops working.")}>
              New link
            </Button>
            <Button variant="destructive"
              type="button"
             
              disabled={busy}
              onClick={() => void change("DELETE", "Turn invites off? The link stops working. Players who already joined stay on the team.")}
            >
              Turn off invites
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="mt-1 text-sm text-muted-foreground">Invites are off. Make a link to let players join the team.</p>
          <Button type="button" className="mt-3" disabled={busy} onClick={() => void change("POST", null)}>
            Create invite link
          </Button>
        </>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-negative">
          {error}
        </p>
      )}
    </div>
  );
}

function AccountList({ accounts, roster, selfId, admin }: { accounts: TeamAccount[]; roster: RosterName[]; selfId: string | null; admin: boolean }) {
  // Accounts still waiting for a name come first: they are the coach's to-do list.
  const sorted = [...accounts].sort((a, b) => Number(isUnlinked(b)) - Number(isUnlinked(a)));
  const linkedTo = new Map(accounts.filter((a) => a.player).map((a) => [a.player!.id, a.username]));
  const waiting = accounts.filter(isUnlinked).length;
  const players = accounts.filter((a) => a.role === "player").length;
  const admins = accounts.filter((a) => a.admin).length;

  return (
    <div className="panel rounded-2xl p-4">
      <h3 className="font-medium">Accounts</h3>
      <p className="mt-1 text-sm text-muted-foreground">
        {players === 0
          ? "No players have joined yet."
          : waiting > 0
            ? `${waiting} new ${waiting === 1 ? "account needs" : "accounts need"} a roster name. Until then they see a waiting page.`
            : "Every player who joined is linked to a roster name."}
      </p>
      {accounts.length > 0 && (
        <ul className="mt-3 divide-y divide-border">
          {sorted.map((a) => (
            <AccountRow
              key={a.id}
              account={a}
              roster={roster}
              linkedTo={linkedTo}
              self={a.id === selfId}
              // An admin sets who else is one; the last admin stays one, so the team always has one.
              canSetAdmin={admin && a.role === "coach" && !(a.admin && admins <= 1)}
              // Only an admin resets or removes an admin: a new password would make a coach one.
              canManage={admin || !a.admin}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

const isUnlinked = (a: TeamAccount) => a.role === "player" && !a.player;

function AccountRow({
  account,
  roster,
  linkedTo,
  self,
  canSetAdmin,
  canManage,
}: {
  account: TeamAccount;
  roster: RosterName[];
  linkedTo: Map<string, string>;
  self: boolean;
  canSetAdmin: boolean;
  canManage: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [temporary, setTemporary] = useState<string | null>(null);

  async function call(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  const link = (playerId: string | null) =>
    call(async () => {
      await api(`/api/team/accounts/${account.id}`, { method: "PATCH", body: { playerId } });
      router.refresh();
    });

  const reset = () => {
    if (!confirm(`Reset the password for ${account.username}? They are signed out and need the new password you get next.`)) return;
    void call(async () => {
      const { password } = await api<{ password: string }>(`/api/team/accounts/${account.id}/password`, { method: "POST" });
      setTemporary(password);
      router.refresh();
    });
  };

  const setAdmin = (admin: boolean) => {
    const what = admin
      ? `Make ${account.username} an admin? They also name players on the video, set up the field and see the tracking, and can make other coaches admins.`
      : `Make ${self ? "yourself" : account.username} a coach? ${self ? "You" : "They"} keep reviewing film and making clips, but no longer see the tracking's setup.`;
    if (!confirm(what)) return;
    void call(async () => {
      await api(`/api/team/accounts/${account.id}/admin`, { method: "PUT", body: { admin } });
      router.refresh();
    });
  };

  const remove = () => {
    const what = account.role === "coach" ? "They lose coach access" : "They no longer see their clips";
    if (!confirm(`Take ${account.username} off the team? ${what} and are signed out. Their roster name and clips stay.`)) return;
    void call(async () => {
      await api(`/api/team/accounts/${account.id}`, { method: "DELETE" });
      router.refresh();
    });
  };

  return (
    <li className="py-3 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-40">
          <p className="truncate font-medium" title={account.username}>
            {account.username}
          </p>
          <p className="text-sm text-muted-foreground">
            {account.role === "coach" ? (account.admin ? "Admin" : "Coach") : account.player ? "Player" : <span className="font-medium text-coaching">Needs a roster name</span>}
            {self && " (you)"}
          </p>
        </div>
        {account.role === "player" && (
          <NativeSelect
            className="sm:w-48"
            value={account.player?.id ?? ""}
            disabled={busy}
            aria-label={`Roster name for ${account.username}`}
            onChange={(e) => void link(e.target.value || null)}
          >
            <option value="">Not linked</option>
            {roster.map((p) => {
              const other = linkedTo.get(p.id);
              const taken = other !== undefined && other !== account.username;
              return (
                <option key={p.id} value={p.id} disabled={taken}>
                  {taken ? `${p.name} (${other})` : p.name}
                </option>
              );
            })}
          </NativeSelect>
        )}
        {(canSetAdmin || (!self && canManage)) && (
          <div className="flex flex-wrap gap-2">
            {canSetAdmin && (
              <Button variant="outline" type="button" disabled={busy} onClick={() => setAdmin(!account.admin)}>
                {account.admin ? "Make coach" : "Make admin"}
              </Button>
            )}
            {!self && canManage && (
              <>
                <Button variant="outline" type="button" disabled={busy} onClick={reset}>
                  Reset password
                </Button>
                <Button variant="destructive" type="button" disabled={busy} onClick={remove} aria-label={`Take ${account.username} off the team`}>
                  Remove
                </Button>
              </>
            )}
          </div>
        )}
      </div>
      {temporary && (
        <p role="status" className="mt-2 rounded-lg bg-coaching-bg p-2.5 text-sm">
          New password for {account.username}: <span className="select-all font-mono font-semibold">{temporary}</span>. Tell them in person; they can change it on
          their account page. It is not shown again.
        </p>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm text-negative">
          {error}
        </p>
      )}
    </li>
  );
}
