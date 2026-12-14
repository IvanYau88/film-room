"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/**
 * A full load, so the header and every server-rendered page pick up the new session. Returned from a
 * `useSubmit` action, it keeps the form busy until the page is gone.
 */
export function go(next: string): "leaving" {
  window.location.assign(next);
  return "leaving";
}

const tab = (on: boolean) =>
  `min-h-10 rounded-lg px-3 text-sm font-medium transition-colors ${on ? "bg-card text-foreground shadow-sm ring-1 ring-border" : "text-muted-foreground hover:text-foreground"}`;

export function ErrorNote({ error, className = "" }: { error: string | null; className?: string }) {
  if (!error) return null;
  return (
    <p role="alert" className={`rounded-lg bg-negative-bg p-2.5 text-sm text-negative ${className}`}>
      {error}
    </p>
  );
}

/** Run `fn` with a busy flag, keeping its error message for the form to show. */
export function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(fn: () => Promise<void | "leaving">) {
    setBusy(true);
    setError(null);
    try {
      if ((await fn()) === "leaving") return;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    }
    setBusy(false);
  }
  return { busy, error, setError, run };
}

/** A password field with a "Show" toggle, so a typo is caught without typing it twice. */
export function PasswordField({
  label,
  value,
  onChange,
  autoComplete,
  hint,
  autoFocus,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: "current-password" | "new-password";
  hint?: string;
  autoFocus?: boolean;
}) {
  const id = useId();
  const [shown, setShown] = useState(false);
  return (
    <div>
      <label className="block text-sm font-medium" htmlFor={id}>
        {label}
      </label>
      <div className="relative mt-1">
        <Input
          id={id}
          type={shown ? "text" : "password"}
          className="pr-16"
          autoComplete={autoComplete}
          autoFocus={autoFocus}
          required
          maxLength={200}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-describedby={hint ? `${id}-hint` : undefined}
        />
        <button
          type="button"
          className="absolute inset-y-0 right-0 rounded-r-lg px-3 text-sm font-medium text-muted-foreground hover:text-foreground"
          aria-pressed={shown}
          aria-label={shown ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          onClick={() => setShown((s) => !s)}
        >
          {shown ? "Hide" : "Show"}
        </button>
      </div>
      {hint && (
        <p id={`${id}-hint`} className="mt-1 text-sm text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );
}

/**
 * Sign in, or create an account. `code` is the team invite from an invite link: it goes along either way,
 * so the account joins the team as it signs in. Without one, a new account can type an invite code.
 * `canEmail`: the site can send email, so a new account may give one and a forgotten password is reset by
 * email; without it, nothing on the form promises an email.
 */
export function SignInForm({
  next,
  code,
  initialMode = "sign-in",
  canEmail = false,
}: {
  next: string;
  code?: string;
  initialMode?: "sign-in" | "sign-up";
  canEmail?: boolean;
}) {
  const [mode, setMode] = useState(initialMode);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [typedCode, setTypedCode] = useState("");
  const [email, setEmail] = useState("");
  const { busy, error, setError, run } = useSubmit();
  const creating = mode === "sign-up";

  const submit = () =>
    run(async () => {
      const teamCode = code ?? (creating ? typedCode.trim() : "");
      await api(creating ? "/api/auth/sign-up" : "/api/auth/sign-in", {
        body: { username, password, ...(teamCode ? { code: teamCode } : {}), ...(creating && canEmail && email.trim() ? { email } : {}) },
      });
      return go(next);
    });

  return (
    <div className="panel rounded-2xl p-4">
      <div className="mb-4 grid grid-cols-2 gap-1 rounded-xl bg-muted p-1">
        {(["sign-in", "sign-up"] as const).map((m) => (
          <button
            key={m}
            type="button"
            className={tab(mode === m)}
            aria-pressed={mode === m}
            onClick={() => {
              setMode(m);
              setError(null);
            }}
          >
            {m === "sign-in" ? "Sign in" : "Create account"}
          </button>
        ))}
      </div>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div>
          <label className="block text-sm font-medium" htmlFor="sign-in-username">
            Username or email
          </label>
          <Input
            id="sign-in-username"
            className="mt-1"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            required
            maxLength={254}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            aria-describedby={creating ? "sign-in-username-hint" : undefined}
          />
          {creating && (
            <p id="sign-in-username-hint" className="mt-1 text-sm text-muted-foreground">
              Anything your coach will recognise.
            </p>
          )}
        </div>
        <PasswordField
          label="Password"
          value={password}
          onChange={setPassword}
          autoComplete={creating ? "new-password" : "current-password"}
          hint={creating ? "At least 8 characters." : undefined}
        />
        {creating && canEmail && (
          <div>
            <label className="block text-sm font-medium" htmlFor="sign-in-email">
              Email <span className="font-normal text-muted-foreground">(optional)</span>
            </label>
            <Input
              id="sign-in-email"
              type="email"
              className="mt-1"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={254}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              aria-describedby="sign-in-email-hint"
            />
            <p id="sign-in-email-hint" className="mt-1 text-sm text-muted-foreground">
              Only for resetting your password. We send a link to confirm it; nobody else sees it.
            </p>
          </div>
        )}
        {creating && !code && (
          <div>
            <label className="block text-sm font-medium" htmlFor="sign-in-code">
              Invite code <span className="font-normal text-muted-foreground">(if your coach gave you one)</span>
            </label>
            <Input
              id="sign-in-code"
              className="mt-1 font-mono uppercase tracking-wider"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={200}
              value={typedCode}
              onChange={(e) => setTypedCode(e.target.value)}
            />
          </div>
        )}
        <Button type="submit" className="w-full" disabled={busy || !username.trim() || !password}>
          {busy ? (creating ? "Creating..." : "Signing in...") : creating ? (code ? "Create account and join" : "Create account") : code ? "Sign in and join" : "Sign in"}
        </Button>
      </form>
      <ErrorNote error={error} className="mt-3" />
      {!creating &&
        (canEmail ? (
          <p className="mt-3 text-sm">
            <Link href="/forgot-password" className="font-medium text-primary underline-offset-4 hover:underline">
              Forgot password?
            </Link>
          </p>
        ) : (
          <p className="mt-3 text-sm text-muted-foreground">Forgot your password? Ask your coach to reset it.</p>
        ))}
    </div>
  );
}

/** Local development without `AUTH_SECRET`: pick who to be. The server refuses this outside development. */
export function DevSignIn({ next, players }: { next: string; players: Array<{ id: string; name: string }> }) {
  const { busy, error, run } = useSubmit();
  const signIn = (body: { as: "admin" | "coach" } | { as: "player"; playerId: string }) =>
    run(async () => {
      await api("/api/auth/dev", { body });
      return go(next);
    });

  return (
    <div className="panel space-y-4 rounded-2xl p-4">
      <p className="text-sm text-muted-foreground">Local development: AUTH_SECRET is not set, so you can also pick who to sign in as. This never appears in production.</p>
      <div className="grid gap-2 sm:grid-cols-2">
        <Button type="button" className="w-full" disabled={busy} onClick={() => void signIn({ as: "admin" })}>
          Sign in as the admin
        </Button>
        <Button variant="outline" type="button" className="w-full" disabled={busy} onClick={() => void signIn({ as: "coach" })}>
          Sign in as a coach
        </Button>
      </div>
      <div>
        <p className="mb-2 text-sm font-medium">Or as a player</p>
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {players.map((p) => (
            <li key={p.id}>
              <Button variant="outline" type="button" className="w-full" disabled={busy} onClick={() => void signIn({ as: "player", playerId: p.id })}>
                {p.name}
              </Button>
            </li>
          ))}
        </ul>
      </div>
      <ErrorNote error={error} />
    </div>
  );
}
