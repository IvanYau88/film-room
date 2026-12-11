"use client";

import { useCallback, useEffect, useEffectEvent, useState } from "react";
import { api } from "@/lib/api";

/** What a load gives a component: the answer for the current key, or why there is none. */
export interface Loaded<T> {
  /** The answer for the current key; undefined while it loads, after an error, or with no key. */
  data: T | undefined;
  error: string | null;
  loading: boolean;
  /** Replaces the answer for the current key, after a save that sends back the new data. */
  set: (data: T) => void;
  /** Loads the current key again. */
  reload: () => void;
}

export interface LoadOptions {
  /** Shown when the error is not an Error with its own message. */
  failure?: string;
  /** While a new key loads, keep showing the last answer instead of none (a list that refreshes after a change). */
  keep?: boolean;
}

/**
 * Loads data for a key: again whenever the key changes, never with a null key. An answer for a key that is no longer
 * current is dropped, and its request aborted, so a slow answer never overwrites a newer one. `load` is read fresh on
 * every load, so a new function does not reload; the key alone says when to.
 */
export function useLoad<T>(key: string | null, load: (signal: AbortSignal) => Promise<T>, { failure = "Something went wrong", keep = false }: LoadOptions = {}): Loaded<T> {
  const [nonce, setNonce] = useState(0);
  const requestKey = key === null ? null : `${nonce}|${key}`;
  // `last` is the latest answer of any key, for `keep`.
  const [result, setResult] = useState<{ key: string; data?: T; error?: string; last?: T } | null>(null);
  const run = useEffectEvent((signal: AbortSignal) => load(signal));

  useEffect(() => {
    if (requestKey === null) return;
    const ctrl = new AbortController();
    run(ctrl.signal)
      .then((data) => {
        if (!ctrl.signal.aborted) setResult({ key: requestKey, data, last: data });
      })
      .catch((e: unknown) => {
        if (!ctrl.signal.aborted) setResult((r) => ({ key: requestKey, error: e instanceof Error ? e.message : failure, last: r?.last }));
      });
    return () => ctrl.abort();
  }, [requestKey, failure]);

  const current = requestKey !== null && result?.key === requestKey ? result : null;
  const set = useCallback(
    (data: T) => {
      if (requestKey !== null) setResult({ key: requestKey, data, last: data });
    },
    [requestKey],
  );
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  const loading = requestKey !== null && current === null;
  const data = current?.data ?? (keep && requestKey !== null ? result?.last : undefined);
  return { data, error: current?.error ?? null, loading, set, reload };
}

/** `useLoad` for one GET from the app's API; `version` reloads it when something it depends on changed. */
export function useApi<T>(url: string | null, { version, ...options }: LoadOptions & { version?: string | number } = {}): Loaded<T> {
  return useLoad<T>(url === null ? null : `${url}#${version ?? ""}`, (signal) => api<T>(url!, { signal }), options);
}
