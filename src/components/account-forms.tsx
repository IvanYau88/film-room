"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { ErrorNote, go, PasswordField, useSubmit } from "./sign-in-form";
import { btnPrimary, field } from "./ui";

/**
 * Join the team as the signed-in account: with the code from an invite link (`code`), or one typed in.
 * Then off to `next`, where the account lands on the waiting page until the coach links it to a name.
 */
export function JoinTeamForm({ code, next = "/" }: { code?: string; next?: string }) {
  const [typed, setTyped] = useState("");
  const { busy, error, run } = useSubmit();
  const join = () =>
    run(async () => {
      await api("/api/auth/join", { body: { code: code ?? typed } });
      return go(next);
    });

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        void join();
      }}
    >
      {!code && (
        <div>
          <label className="block text-sm font-medium" htmlFor="join-code">
            Invite code
          </label>
          <input
            id="join-code"
            className={`${field} mt-1 font-mono uppercase tracking-wider`}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            required
            maxLength={200}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
        </div>
      )}
      <button type="submit" className={`${btnPrimary} w-full`} disabled={busy || (!code && !typed.trim())}>
        {busy ? "Joining..." : "Join the team"}
      </button>
      <ErrorNote error={error} />
    </form>
  );
}

/** Change your own password. After the coach's reset, the current password is the temporary one. */
export function ChangePasswordForm({ next, temporary }: { next: string; temporary: boolean }) {
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [done, setDone] = useState(false);
  const { busy, error, run } = useSubmit();
  const submit = () =>
    run(async () => {
      await api("/api/account/password", { body: { current, password } });
      if (temporary) return go(next);
      setCurrent("");
      setPassword("");
      setDone(true);
    });

  return (
    <form
      className="space-y-3 rounded-2xl border border-line bg-surface p-4"
      onSubmit={(e) => {
        e.preventDefault();
        setDone(false);
        void submit();
      }}
    >
      <PasswordField
        label={temporary ? "Temporary password" : "Current password"}
        value={current}
        onChange={setCurrent}
        autoComplete="current-password"
        autoFocus={temporary}
      />
      <PasswordField label="New password" value={password} onChange={setPassword} autoComplete="new-password" hint="At least 8 characters." />
      <button type="submit" className={`${btnPrimary} w-full`} disabled={busy || !current || !password}>
        {busy ? "Saving..." : "Change password"}
      </button>
      {done && (
        <p role="status" className="rounded-lg bg-positive-bg p-2.5 text-sm text-positive">
          Password changed. You stay signed in here; other devices need the new password.
        </p>
      )}
      <ErrorNote error={error} />
    </form>
  );
}
