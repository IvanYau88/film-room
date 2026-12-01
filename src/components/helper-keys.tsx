"use client";

import { useState, useSyncExternalStore } from "react";
import { api } from "@/lib/api";
import type { HelperKeyInfo } from "@/lib/types";
import { btn, btnDanger, btnPrimary, field } from "./ui";

const noSubscribe = () => () => {};

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "never");

/**
 * Coach: keys for tracking helpers (README "Track this film"), one per PC or rented machine. A new key is
 * shown once, with the command that starts a helper with it.
 */
export function HelperKeys({ initial }: { initial: HelperKeyInfo[] }) {
  const origin = useSyncExternalStore(
    noSubscribe,
    () => window.location.origin,
    () => "",
  );
  const [keys, setKeys] = useState(initial);
  const [name, setName] = useState("");
  const [made, setMade] = useState<{ name: string; key: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function make(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      const res = await api<{ key: string; keys: HelperKeyInfo[] }>("/api/team/helper-keys", { body: { name } });
      setKeys(res.keys);
      setMade({ name: name.trim(), key: res.key });
      setName("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not make the key");
    } finally {
      setBusy(false);
    }
  }

  async function remove(k: HelperKeyInfo) {
    if (!confirm(`Remove the key "${k.name}"? A helper using it stops working at its next call.`)) return;
    setBusy(true);
    setError(null);
    try {
      setKeys((await api<{ keys: HelperKeyInfo[] }>(`/api/team/helper-keys/${k.id}`, { method: "DELETE" })).keys);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove the key");
    } finally {
      setBusy(false);
    }
  }

  const command = made
    ? `export TRACKER_HELPER_TOKEN='${made.key}'\nscripts/uv.sh run tracker agent --site ${origin} --kinds field`
    : "";

  return (
    <section aria-labelledby="helper-keys-heading" className="mt-10 space-y-3">
      <div>
        <h2 id="helper-keys-heading" className="text-lg font-semibold tracking-tight">
          Tracking helpers
        </h2>
        <p className="mt-1 text-soft">
          A tracking helper on a PC or a rented GPU machine works Track this film and Fill in this film. Make a key for each
          machine; removing it stops that helper.
        </p>
      </div>

      {keys.length > 0 && (
        <ul className="divide-y divide-line rounded-xl glass text-sm">
          {keys.map((k) => (
            <li key={k.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
              <span className="font-medium">{k.name}</span>
              <span className="text-soft">made {when(k.createdAt)}, last used {when(k.lastSeenAt)}</span>
              <button type="button" className={`ml-auto ${btnDanger}`} disabled={busy} onClick={() => remove(k)}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={make} className="flex flex-wrap items-center gap-2">
        <input
          className={field}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Name, e.g. Sam's laptop"
          maxLength={60}
          aria-label="Helper name"
        />
        <button type="submit" className={btnPrimary} disabled={busy || !name.trim()}>
          Make key
        </button>
      </form>

      {made && (
        <div className="space-y-2 rounded-xl glass p-3 text-sm" role="status">
          <p>
            Key for <span className="font-medium">{made.name}</span>. It is shown only now: copy it into the helper&rsquo;s
            terminal. In the tracker folder, run:
          </p>
          <pre className="overflow-x-auto whitespace-pre rounded-lg bg-black/40 p-2 font-mono text-xs">{command}</pre>
          <p className="text-xs text-soft">
            For tracking on a GPU machine use <code>--kinds track</code>, or leave <code>--kinds</code> out for both.
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              className={btn}
              onClick={async () => {
                await navigator.clipboard.writeText(command);
                setCopied(true);
              }}
            >
              {copied ? "Copied" : "Copy"}
            </button>
            <button type="button" className={btn} onClick={() => setMade(null)}>
              Done
            </button>
          </div>
        </div>
      )}

      {error && (
        <p className="text-sm text-negative" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
