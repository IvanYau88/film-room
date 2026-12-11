import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const APP = resolve(__dirname);
const SMOKE = resolve(__dirname, "../../e2e/smoke.spec.ts");

/** Pages the smoke run cannot reach, and why. Keep this short: a page here is checked by hand. */
const NOT_VISITED: Record<string, string> = {
  waiting: "needs a real account that is not on the team, and accounts need AUTH_SECRET, which turns off the development sign-in the run uses",
};

function pages(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return pages(path);
    return name === "page.tsx" ? [relative(APP, dir).replaceAll("\\", "/")] : [];
  });
}

/** `films/[id]` matches `/films/${seed.filmId}` and `/films/abc`, and nothing deeper. */
const pathPattern = (page: string) =>
  new RegExp(`^/${page.split("/").map((s) => (/^\[.+\]$/.test(s) ? "(\\$\\{[^}]+\\}|[^/]+)" : s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("/")}\\$?$`);

/** Every path the smoke run opens (`page.goto`) or lands on (`toHaveURL`). */
function visited(): string[] {
  const spec = readFileSync(SMOKE, "utf8");
  return [...spec.matchAll(/(?:goto|toHaveURL)\((?:new RegExp\()?(["'`])(.*?)\1/g)].map((m) => m[2]!.split("?")[0]!);
}

describe("the end-to-end smoke run", () => {
  it("finds the pages and the visits", () => {
    expect(pages(APP)).toContain("films/[id]");
    expect(visited()).toContain("/");
  });

  it("visits every page, so a new page gets its console, theme and width checks", () => {
    const paths = visited();
    const missing = pages(APP)
      .filter((page) => !(page in NOT_VISITED))
      .filter((page) => !paths.some((p) => (page === "" ? p === "/" : pathPattern(page).test(p))));
    expect(missing, "add a test that opens these pages to e2e/smoke.spec.ts").toEqual([]);
  });

  it("lists only real pages as not visited", () => {
    expect(Object.keys(NOT_VISITED).filter((p) => !pages(APP).includes(p))).toEqual([]);
  });
});
