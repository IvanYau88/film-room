"use client";

import { useEffect, useRef } from "react";
import { namingAnswer, type KeyPlace, type NamingAnswer } from "@/lib/naming-keys";

export type NamingKeyHandlers = Partial<Record<NamingAnswer, () => void>>;

function placeOf(target: EventTarget | null): KeyPlace {
  if (!(target instanceof Element)) return "page";
  if (target.closest("input, textarea, select, [contenteditable]")) return "typing";
  if (target.closest("button, a, summary, [role=button], [role=tab]")) return "control";
  return "page";
}

/**
 * Answer the naming question on screen from the keyboard (`naming-keys.ts`). Null handlers (busy, or another
 * panel has the question) listen to nothing. Caught before the review screen's own keys, so S skips here
 * instead of marking a clip's start.
 */
export function useNamingKeys(handlers: NamingKeyHandlers | null) {
  const ref = useRef(handlers);
  useEffect(() => {
    ref.current = handlers;
  });
  const on = handlers !== null;
  useEffect(() => {
    if (!on) return;
    const onKey = (e: KeyboardEvent) => {
      const answer = namingAnswer(e, placeOf(e.target));
      const handle = answer && ref.current?.[answer];
      if (!handle) return;
      e.preventDefault();
      e.stopPropagation();
      handle();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [on]);
}

/** A key as the hint line shows it. */
export function Key({ children }: { children: string }) {
  return <kbd className="rounded border border-current/40 px-1 text-[10px]">{children}</kbd>;
}
