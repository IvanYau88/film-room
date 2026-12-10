"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/** An action done after a delay unless cancelled first: starting it again replaces it, and unmounting cancels it. */
export function useTimeout(): { start: (ms: number, action: () => void) => void; cancel: () => void } {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const start = useCallback(
    (ms: number, action: () => void) => {
      cancel();
      timer.current = setTimeout(() => {
        timer.current = null;
        action();
      }, ms);
    },
    [cancel],
  );
  useEffect(() => cancel, [cancel]);
  return useMemo(() => ({ start, cancel }), [start, cancel]);
}

/** A value shown for `ms` (a "Link copied" note), then gone; showing another restarts the time. */
export function useFlash<T>(ms: number): [T | null, (value: T) => void] {
  const [value, setValue] = useState<T | null>(null);
  const { start } = useTimeout();
  const show = useCallback(
    (next: T) => {
      setValue(next);
      start(ms, () => setValue(null));
    },
    [start, ms],
  );
  return [value, show];
}
