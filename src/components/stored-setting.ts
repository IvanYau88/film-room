"use client";

import { useCallback, useSyncExternalStore } from "react";

/**
 * A small per-browser setting in localStorage (theater mode, the open review tab, the sidebar width), shared by
 * every component that reads it. Storage can be blocked (private windows, strict settings); then the value
 * lasts until the page reloads. The server render always uses `serverValue`, and React swaps in the stored
 * value after hydration, so the two never mismatch.
 */
export type StoredSetting<T> = {
  get: () => T;
  set: (value: T) => void;
  subscribe: (listener: () => void) => () => void;
};

export function storedSetting<T>(key: string, parse: (raw: string | null) => T, serialize: (value: T) => string | null): StoredSetting<T> {
  const listeners = new Set<() => void>();
  let fallback: T = parse(null);
  // Cached so `get` returns the same value until it changes, as useSyncExternalStore needs.
  let cached: { raw: string | null; value: T } | null = null;

  function get(): T {
    let raw: string | null;
    try {
      raw = localStorage.getItem(key);
    } catch {
      return fallback;
    }
    if (raw === null) return fallback;
    if (cached?.raw !== raw) cached = { raw, value: parse(raw) };
    return cached.value;
  }

  function set(value: T) {
    fallback = value;
    const raw = serialize(value);
    try {
      if (raw === null) localStorage.removeItem(key);
      else localStorage.setItem(key, raw);
    } catch {
      // Blocked: `fallback` keeps it for this page.
    }
    listeners.forEach((l) => l());
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  return { get, set, subscribe };
}

/** The setting's value, re-rendering when it changes; `serverValue` for the server render and hydration. */
export function useStoredSetting<T>(setting: StoredSetting<T>, serverValue: T): [T, (value: T) => void] {
  const value = useSyncExternalStore(setting.subscribe, setting.get, () => serverValue);
  const set = useCallback((v: T) => setting.set(v), [setting]);
  return [value, set];
}
