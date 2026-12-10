"use client";

import { useEffect, type DependencyList } from "react";

/**
 * One run of a poll: called now, then again once each answer is in, and it returns how long to wait before the next
 * call, or null to stop. `isCurrent` turns false once the run has stopped, for an answer that arrives after that.
 */
export type Poll = (isCurrent: () => boolean) => Promise<number | null>;

/**
 * Asks the server again and again, one call at a time, so a slow answer never overlaps the next question. `start`
 * sets up one run and returns its poll (or null when there is nothing to ask); a change in `deps` stops the run and
 * starts another.
 */
export function usePollEffect(start: () => Poll | null, deps: DependencyList): void {
  useEffect(
    () => {
      const poll = start();
      if (!poll) return;
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const isCurrent = () => !stopped;
      const run = async () => {
        const wait = await poll(isCurrent);
        if (!stopped && wait !== null) timer = setTimeout(() => void run(), wait);
      };
      void run();
      return () => {
        stopped = true;
        clearTimeout(timer);
      };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the call site's `deps` are checked against `start` there (additionalEffectHooks)
    deps,
  );
}
