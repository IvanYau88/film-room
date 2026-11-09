import { describe, expect, it } from "vitest";
import { looksLikeEmail, MIN_SECRET_LENGTH, normalizeEmail, resolveAuthConfig, safeNext } from "./config";

const SECRET = "x".repeat(MIN_SECRET_LENGTH);
const SUPABASE = { SUPABASE_URL: "https://abc.supabase.co/", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_k" };

describe("auth config", () => {
  it("uses development sign-in only without Supabase and outside production", () => {
    expect(resolveAuthConfig({ NODE_ENV: "development" })).toMatchObject({ devSignIn: true, supabase: null, problems: [] });
    expect(resolveAuthConfig({ NODE_ENV: "development", ...SUPABASE, COACH_EMAILS: "c@x.io", AUTH_SECRET: SECRET })).toMatchObject({
      devSignIn: false,
      supabase: { url: "https://abc.supabase.co", key: "sb_publishable_k" },
    });
    const prod = resolveAuthConfig({ NODE_ENV: "production", AUTH_SECRET: SECRET });
    expect(prod.devSignIn).toBe(false);
    expect(prod.problems.join(" ")).toMatch(/SUPABASE_URL/);
  });

  it("has a development secret only for the development sign-in, otherwise needs a long enough AUTH_SECRET", () => {
    expect(resolveAuthConfig({ NODE_ENV: "development" }).secret).toBeTruthy();
    const devWithSupabase = resolveAuthConfig({ NODE_ENV: "development", ...SUPABASE, COACH_EMAILS: "c@x.io" });
    expect(devWithSupabase.secret).toBeNull();
    expect(devWithSupabase.problems).toEqual(["AUTH_SECRET is not set."]);
    expect(resolveAuthConfig({ NODE_ENV: "development", ...SUPABASE, AUTH_SECRET: SECRET, COACH_EMAILS: "c@x.io" })).toMatchObject({
      secret: SECRET,
      problems: [],
    });
    expect(resolveAuthConfig({ NODE_ENV: "production", ...SUPABASE }).secret).toBeNull();
    const short = resolveAuthConfig({ NODE_ENV: "production", ...SUPABASE, AUTH_SECRET: "short" });
    expect(short.secret).toBeNull();
    expect(short.problems.join(" ")).toMatch(/at least 32/);
    expect(resolveAuthConfig({ NODE_ENV: "production", ...SUPABASE, AUTH_SECRET: SECRET, COACH_EMAILS: "c@x.io" })).toMatchObject({
      secret: SECRET,
      production: true,
      problems: [],
    });
  });

  it("reads coach emails in any case and separator, and warns when there are none", () => {
    const config = resolveAuthConfig({ ...SUPABASE, COACH_EMAILS: " Coach@Team.org, second@team.org;third@team.org " });
    expect([...config.coachEmails]).toEqual(["coach@team.org", "second@team.org", "third@team.org"]);
    expect(resolveAuthConfig({ ...SUPABASE }).problems.join(" ")).toMatch(/COACH_EMAILS/);
  });

  it("needs both Supabase settings", () => {
    const half = resolveAuthConfig({ SUPABASE_URL: "https://abc.supabase.co" });
    expect(half.supabase).toBeNull();
    expect(half.problems.join(" ")).toMatch(/both/);
  });
});

describe("emails and return paths", () => {
  it("normalises and sanity-checks emails", () => {
    expect(normalizeEmail("  Josh@Example.COM ")).toBe("josh@example.com");
    expect(looksLikeEmail("josh@example.com")).toBe(true);
    for (const bad of ["josh", "josh@", "@example.com", "jo sh@example.com", "josh@example"]) expect(looksLikeEmail(bad)).toBe(false);
  });

  it("only returns to a path on this site", () => {
    expect(safeNext("/players/josh")).toBe("/players/josh");
    const bad = [undefined, null, "", "https://evil.example", "//evil.example", "/\\evil.example", "/sign-in?next=/x"];
    const browserStripped = ["/\t/evil.example", "/\n/evil", "/\r/evil", "/ /evil", "/\u0000/evil", "/\x7f/evil"];
    for (const next of [...bad, ...browserStripped]) {
      expect(safeNext(next), JSON.stringify(next)).toBe("/");
    }
  });
});
