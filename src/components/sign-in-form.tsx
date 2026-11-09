"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { btn, btnPrimary, field } from "./ui";

/** A full load, so the header and every server-rendered page pick up the new session. */
const go = (next: string) => window.location.assign(next);

export function SignInForm({ next }: { next: string }) {
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(fn: () => Promise<void>) {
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

  const sendCode = () =>
    run(async () => {
      await api("/api/auth/code", { body: { email } });
      setCode("");
      setStep("code");
    });

  const verify = () =>
    run(async () => {
      await api("/api/auth/verify", { body: { email, code } });
      go(next);
    });

  return (
    <div className="rounded-2xl border border-line bg-surface p-4">
      {step === "email" ? (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void sendCode();
          }}
        >
          <label className="block text-sm font-medium" htmlFor="sign-in-email">
            Email
          </label>
          <input
            id="sign-in-email"
            type="email"
            className={field}
            autoComplete="email"
            autoFocus
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <button type="submit" className={`${btnPrimary} w-full`} disabled={busy || !email.trim()}>
            {busy ? "Sending..." : "Email me a code"}
          </button>
        </form>
      ) : (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void verify();
          }}
        >
          <p className="text-sm">
            We emailed a code to <span className="font-medium">{email}</span>. It can take a minute; check spam too.
          </p>
          <label className="block text-sm font-medium" htmlFor="sign-in-code">
            Code
          </label>
          <input
            id="sign-in-code"
            className={`${field} tnum font-mono tracking-widest`}
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
            required
            maxLength={12}
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
          <button type="submit" className={`${btnPrimary} w-full`} disabled={busy || code.replace(/\s/g, "").length < 6}>
            {busy ? "Checking..." : "Sign in"}
          </button>
          <div className="flex flex-wrap justify-between gap-2 text-sm">
            <button type="button" className="font-medium text-soft underline underline-offset-2 hover:text-ink" disabled={busy} onClick={() => void sendCode()}>
              Send a new code
            </button>
            <button
              type="button"
              className="font-medium text-soft underline underline-offset-2 hover:text-ink"
              disabled={busy}
              onClick={() => {
                setStep("email");
                setError(null);
              }}
            >
              Use a different email
            </button>
          </div>
        </form>
      )}
      {error && (
        <p role="alert" className="mt-3 rounded-lg bg-negative-bg p-2.5 text-sm text-negative">
          {error}
        </p>
      )}
    </div>
  );
}

/** Local development without Supabase: pick who to be. The server refuses this outside development. */
export function DevSignIn({ next, players }: { next: string; players: Array<{ id: string; name: string }> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function signIn(body: { as: "coach" } | { as: "player"; playerId: string }) {
    setBusy(true);
    setError(null);
    try {
      await api("/api/auth/dev", { body });
      go(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4 rounded-2xl border border-dashed border-line bg-surface p-4">
      <p className="text-sm text-soft">
        Local development: Supabase is not configured, so pick who to sign in as. This never appears in production.
      </p>
      <button type="button" className={`${btnPrimary} w-full`} disabled={busy} onClick={() => void signIn({ as: "coach" })}>
        Sign in as the coach
      </button>
      <div>
        <p className="mb-2 text-sm font-medium">Or as a player</p>
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {players.map((p) => (
            <li key={p.id}>
              <button type="button" className={`${btn} w-full`} disabled={busy} onClick={() => void signIn({ as: "player", playerId: p.id })}>
                {p.name}
              </button>
            </li>
          ))}
        </ul>
      </div>
      {error && (
        <p role="alert" className="rounded-lg bg-negative-bg p-2.5 text-sm text-negative">
          {error}
        </p>
      )}
    </div>
  );
}
