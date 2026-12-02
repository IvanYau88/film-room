"use client";

import { useSyncExternalStore } from "react";

const noSubscribe = () => () => {};

/**
 * A moment in the viewer's own time zone and locale. The server cannot know either, so it renders nothing and
 * the browser fills it in after hydration; formatting on both sides would differ and break hydration, which
 * re-renders the whole page and drops the theme set before paint.
 */
export function LocalTime({ iso, options }: { iso: string; options?: Intl.DateTimeFormatOptions }) {
  const text = useSyncExternalStore(
    noSubscribe,
    () => new Date(iso).toLocaleString(undefined, options ?? { dateStyle: "medium", timeStyle: "short" }),
    () => "",
  );
  return <time dateTime={iso}>{text}</time>;
}
