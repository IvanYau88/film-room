"use client";

import { Moon, Sun } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";
import { resolveTheme, THEME_COLOR, THEME_KEY, type Theme } from "@/lib/theme";

const CHANGE = "film-room-theme-change";

function subscribe(onChange: () => void) {
  // Another tab changing the theme changes this one too.
  const onStorage = (e: StorageEvent) => {
    if (e.key !== THEME_KEY || (e.newValue !== "light" && e.newValue !== "dark")) return;
    paint(e.newValue, onChange);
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

/**
 * Puts the theme on the page, then calls `painted`. The browser cross-fades the old picture into the new one (a view
 * transition), so no element's own transitions are touched; with reduced motion, or a browser without view
 * transitions, the colours switch at once. The theme lands a frame later inside a view transition, which is why
 * anything reading it waits for `painted`.
 */
function paint(theme: Theme, painted: () => void) {
  const apply = () => {
    document.documentElement.dataset.theme = theme;
    // The layout's two media-scoped tags follow the system; a manual choice has to win in both.
    for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) meta.content = THEME_COLOR[theme];
    painted();
  };
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (typeof document.startViewTransition === "function" && !still) document.startViewTransition(apply);
  else apply();
}

function choose(theme: Theme) {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Private mode or blocked storage: the choice still holds for this page.
  }
  paint(theme, () => window.dispatchEvent(new Event(CHANGE)));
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
      className="theme-toggle nav-link size-9 shrink-0 justify-center p-0"
    >
      {/* Both icons are in the markup and CSS shows the one for the theme, so the server render is never wrong. */}
      <Sun className="theme-toggle-sun size-[1.125rem]" aria-hidden />
      <Moon className="theme-toggle-moon size-[1.125rem]" aria-hidden />
    </button>
  );
}
