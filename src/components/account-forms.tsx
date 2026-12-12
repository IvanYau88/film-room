"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { ErrorNote, go, PasswordField, useSubmit } from "./sign-in-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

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
          <Input
            id="join-code"
            className="mt-1 font-mono uppercase tracking-wider"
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
      <Button type="submit" className="w-full" disabled={busy || (!code && !typed.trim())}>
        {busy ? "Joining..." : "Join the team"}
      </Button>
      <ErrorNote error={error} />
    </form>
  );
}

/** Change your own password. After the coach's reset, the current password is the one the coach handed over. */
export function ChangePasswordForm() {
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [done, setDone] = useState(false);
  const { busy, error, run } = useSubmit();
  const submit = () =>
    run(async () => {
      await api("/api/account/password", { body: { current, password } });
      setCurrent("");
      setPassword("");
      setDone(true);
    });

  return (
    <form
      className="space-y-3 panel rounded-2xl p-4"
      onSubmit={(e) => {
        e.preventDefault();
        setDone(false);
        void submit();
      }}
    >
      <PasswordField
        label="Current password"
        value={current}
        onChange={setCurrent}
        autoComplete="current-password"
      />
      <PasswordField label="New password" value={password} onChange={setPassword} autoComplete="new-password" hint="At least 8 characters." />
      <Button type="submit" className="w-full" disabled={busy || !current || !password}>
        {busy ? "Saving..." : "Change password"}
      </Button>
      {done && (
        <p role="status" className="rounded-lg bg-positive-bg p-2.5 text-sm text-positive">
          Password changed. You stay signed in here; other devices need the new password.
        </p>
      )}
      <ErrorNote error={error} />
    </form>
  );
}
