/** Light and dark glass themes. The choice lives in `data-theme` on <html> and in localStorage. */
export type Theme = "light" | "dark";

export const THEME_KEY = "film-room-theme";

/** Browser chrome colour per theme: the page background (`--chalk` in `globals.css`). */
export const THEME_COLOR: Record<Theme, string> = { light: "#f3f5fa", dark: "#080c18" };

/** A stored choice wins; with none (first visit), the system preference decides. */
export function resolveTheme(stored: string | null, systemDark: boolean): Theme {
  if (stored === "light" || stored === "dark") return stored;
  return systemDark ? "dark" : "light";
}

/**
 * Runs in <head> before the first paint, so the page never shows the wrong theme.
 * Kept as a string of plain ES5 because it is inlined, not bundled; it mirrors `resolveTheme`.
 */
export const THEME_SCRIPT = `(function(){var t;try{t=localStorage.getItem(${JSON.stringify(THEME_KEY)})}catch(e){}
if(t!=="light"&&t!=="dark"){t=window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"}
document.documentElement.setAttribute("data-theme",t)})()`;
