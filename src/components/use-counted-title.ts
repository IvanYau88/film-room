"use client";

import { useEffect } from "react";
import { countedTitle } from "@/lib/counted-title";

/**
 * Shows `n` in the browser tab's title while this screen is open, so waiting drafts show from another tab.
 * Next.js writes the page's own title after hydration (and on navigation), so the count is put back whenever
 * the title changes.
 */
export function useCountedTitle(n: number) {
  useEffect(() => {
    const apply = () => {
      const want = countedTitle(document.title, n);
      if (document.title !== want) document.title = want;
    };
    apply();
    const watch = new MutationObserver(apply);
    watch.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => {
      watch.disconnect();
      document.title = countedTitle(document.title, 0);
    };
  }, [n]);
}
