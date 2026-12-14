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

/**
 * The account's own email, for password reset links: saved unconfirmed and mailed a link to confirm it.
 * Only the account itself sees it. Changing it takes the current password, since the email can reset it.
 */
export function EmailForm({ initial }: { initial: { email: string | null; verified: boolean } }) {
  const [saved, setSaved] = useState(initial);
  const [email, setEmail] = useState(initial.email ?? "");
  const [password, setPassword] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const { busy, error, run } = useSubmit();
  const save = (value: string) =>
    run(async () => {
      const next = await api<{ email: string | null; verified: boolean }>("/api/account/email", { body: { email: value, password } });
      setSaved(next);
      setEmail(next.email ?? "");
      setPassword("");
      setSentTo(next.email && !next.verified ? next.email : null);
    });
  const typed = email.trim().toLowerCase();
  const unchanged = typed === (saved.email ?? "");

  return (
    <form
      className="panel space-y-3 rounded-2xl p-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save(email);
      }}
    >
      <div>
        <label className="block text-sm font-medium" htmlFor="account-email">
          Email
        </label>
        <Input
          id="account-email"
          type="email"
          className="mt-1"
          autoComplete="email"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={254}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          aria-describedby="account-email-state"
        />
        <p id="account-email-state" className="mt-1 text-sm text-muted-foreground">
          {!saved.email
            ? "Add one to reset your password by email if you forget it. Nobody else sees it."
            : saved.verified
              ? "Confirmed: a forgotten password can be reset by email."
              : "Not confirmed yet: open the link we emailed to confirm it."}
        </p>
      </div>
      <PasswordField label="Your password" value={password} onChange={setPassword} autoComplete="current-password" />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="flex-1" disabled={busy || !typed || !password || (unchanged && saved.verified)}>
          {busy ? "Saving..." : unchanged && saved.email && !saved.verified ? "Send the link again" : "Save email"}
        </Button>
        {saved.email && (
          <Button type="button" variant="outline" disabled={busy || !password} onClick={() => void save("")}>
            Remove
          </Button>
        )}
      </div>
      {sentTo && (
        <p role="status" className="rounded-lg bg-positive-bg p-2.5 text-sm text-positive">
          We emailed a link to confirm it. Open it within a day.
        </p>
      )}
      <ErrorNote error={error} />
    </form>
  );
}
