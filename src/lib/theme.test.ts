import { describe, expect, it } from "vitest";
import { resolveTheme, THEME_KEY, THEME_SCRIPT } from "./theme";

describe("resolveTheme", () => {
  it("follows the system preference on a first visit", () => {
    expect(resolveTheme(null, true)).toBe("dark");
    expect(resolveTheme(null, false)).toBe("light");
  });

  it("lets a stored choice override the system preference", () => {
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });

  it("ignores a stored value that is not a theme", () => {
    expect(resolveTheme("sepia", true)).toBe("dark");
  });
});

describe("THEME_SCRIPT", () => {
  /** Runs the inlined script against a fake browser and returns the theme it set. */
  function run(stored: string | null, systemDark: boolean, storageThrows = false): string | undefined {
    const attrs: Record<string, string> = {};
    const storage = {
      getItem: (key: string) => {
        if (storageThrows) throw new Error("blocked");
        return key === THEME_KEY ? stored : null;
      },
    };
    const win = { matchMedia: () => ({ matches: systemDark }) };
    const doc = { documentElement: { setAttribute: (k: string, v: string) => void (attrs[k] = v) } };
    new Function("localStorage", "window", "document", THEME_SCRIPT)(storage, win, doc);
    return attrs["data-theme"];
  }

  it("agrees with resolveTheme", () => {
    for (const stored of [null, "light", "dark", "sepia"]) {
      for (const systemDark of [true, false]) {
        expect(run(stored, systemDark)).toBe(resolveTheme(stored, systemDark));
      }
    }
  });

  it("falls back to the system preference when storage is blocked", () => {
    expect(run("light", true, true)).toBe("dark");
  });
});
