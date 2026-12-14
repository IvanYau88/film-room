"use client";

import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ErrorNote, PasswordField, useSubmit } from "./sign-in-form";

const linkClass = "font-medium text-primary underline-offset-4 hover:underline";

function Done({ children }: { children: React.ReactNode }) {
  return (
    <p role="status" className="rounded-lg bg-positive-bg p-2.5 text-sm text-positive">
      {children}
    </p>
  );
}

/** Ask for a reset link by username or email. The answer is the same whether or not anything matched. */
export function ForgotPasswordForm() {
  const [identifier, setIdentifier] = useState("");
  const [sent, setSent] = useState<string | null>(null);
  const { busy, error, run } = useSubmit();
  const submit = () =>
    run(async () => {
      const { message } = await api<{ message: string }>("/api/auth/forgot-password", { body: { identifier } });
      setSent(message);
    });

  return (
    <div className="panel space-y-3 rounded-2xl p-4">
      {sent ? (
        <Done>{sent}</Done>
      ) : (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div>
            <label className="block text-sm font-medium" htmlFor="forgot-identifier">
              Username or email
            </label>
            <Input
              id="forgot-identifier"
              className="mt-1"
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              autoFocus
              required
              maxLength={254}
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
            />
          </div>
          <Button type="submit" className="w-full" disabled={busy || !identifier.trim()}>
            {busy ? "Sending..." : "Send a reset link"}
          </Button>
          <ErrorNote error={error} />
        </form>
      )}
      <p className="text-sm text-muted-foreground">
        No email on your account? Ask your coach to reset your password. <Link href="/sign-in" className={linkClass}>Back to sign in</Link>
      </p>
    </div>
  );
}

/** Choose a new password with an emailed link's token. */
export function ResetPasswordForm({ token }: { token: string }) {
  const [password, setPassword] = useState("");
  const [done, setDone] = useState(false);
  const { busy, error, run } = useSubmit();
  const submit = () =>
    run(async () => {
      await api("/api/auth/reset-password", { body: { token, password } });
      setDone(true);
    });

  if (done) {
    return (
      <div className="panel space-y-3 rounded-2xl p-4">
        <Done>Password changed. Every device was signed out, so sign in with your new password.</Done>
        <Button asChild className="w-full">
          <Link href="/sign-in">Sign in</Link>
        </Button>
      </div>
    );
  }
  return (
    <form
      className="panel space-y-3 rounded-2xl p-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <PasswordField label="New password" value={password} onChange={setPassword} autoComplete="new-password" hint="At least 8 characters." autoFocus />
      <Button type="submit" className="w-full" disabled={busy || !password}>
        {busy ? "Saving..." : "Set new password"}
      </Button>
      <ErrorNote error={error} />
    </form>
  );
}

/** Confirm an email from its link: a button, so a mail scanner that opens links confirms nothing. */
export function ConfirmEmailForm({ token, email }: { token: string; email: string }) {
  const [done, setDone] = useState(false);
  const { busy, error, run } = useSubmit();
  const confirm = () =>
    run(async () => {
      await api("/api/auth/verify-email", { body: { token } });
      setDone(true);
    });

  return (
    <div className="panel space-y-3 rounded-2xl p-4">
      {done ? (
        <Done>Email confirmed. If you forget your password, you can reset it from the sign-in page.</Done>
      ) : (
        <>
          <p className="text-sm">
            Use <span className="font-medium [overflow-wrap:anywhere]">{email}</span> for password reset links?
          </p>
          <Button type="button" className="w-full" disabled={busy} onClick={() => void confirm()}>
            {busy ? "Confirming..." : "Confirm email"}
          </Button>
          <ErrorNote error={error} />
        </>
      )}
    </div>
  );
}
