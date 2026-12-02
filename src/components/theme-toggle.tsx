"use client";

import { useEffect, useSyncExternalStore } from "react";
import { resolveTheme, THEME_COLOR, THEME_KEY, type Theme } from "@/lib/theme";

const CHANGE = "film-room-theme-change";

function subscribe(onChange: () => void) {
  // Another tab changing the theme changes this one too.
  const onStorage = (e: StorageEvent) => {
    if (e.key !== THEME_KEY || (e.newValue !== "light" && e.newValue !== "dark")) return;
    paint(e.newValue);
    onChange();
  };
  window.addEventListener(CHANGE, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CHANGE, onChange);
    window.removeEventListener("storage", onStorage);
  };
}

const current = (): Theme => (document.documentElement.dataset.theme === "dark" ? "dark" : "light");
const onServer = (): Theme => "light";

let fade: number | undefined;

/** Puts the theme on the page; colours cross-fade for one transition (`.theme-switching`). */
function paint(theme: Theme) {
  const root = document.documentElement;
  root.classList.add("theme-switching");
  root.dataset.theme = theme;
  // The layout's two media-scoped tags follow the system; a manual choice has to win in both.
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) meta.content = THEME_COLOR[theme];
  window.clearTimeout(fade);
  fade = window.setTimeout(() => root.classList.remove("theme-switching"), 320);
}

function choose(theme: Theme) {
  paint(theme);
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Private mode or blocked storage: the choice still holds for this page.
  }
  window.dispatchEvent(new Event(CHANGE));
}

/** Light/dark switch for the header. The script in `layout.tsx` has already set the theme by the time this renders. */
export function ThemeToggle() {
  // If React ever re-renders <html> from scratch (a hydration error does), the attribute the head script set is
  // gone and the page falls back to light: put the chosen theme back.
  useEffect(() => {
    const root = document.documentElement;
    if (root.dataset.theme === "light" || root.dataset.theme === "dark") return;
    let stored: string | null = null;
    try {
      stored = localStorage.getItem(THEME_KEY);
    } catch {
      // As in `choose`.
    }
    root.dataset.theme = resolveTheme(stored, window.matchMedia("(prefers-color-scheme: dark)").matches);
    window.dispatchEvent(new Event(CHANGE));
  });
  const theme = useSyncExternalStore(subscribe, current, onServer);
  const next: Theme = theme === "dark" ? "light" : "dark";

  return (
    <button
      type="button"
      onClick={() => choose(next)}
      aria-label={`Switch to ${next} theme`}
      title={`Switch to ${next} theme`}
      className="theme-toggle nav-link grid size-10 shrink-0 place-items-center p-0"
    >
      {/* Both icons are in the markup and CSS shows the one for the theme, so the server render is never wrong. */}
      <svg viewBox="0 0 24 24" className="theme-toggle-sun size-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" />
      </svg>
      <svg
        viewBox="0 0 24 24"
        className="theme-toggle-moon size-5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d="M20 14.2A8.2 8.2 0 0 1 9.8 4a8.2 8.2 0 1 0 10.2 10.2z" />
      </svg>
    </button>
  );
}
