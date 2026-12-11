import { describe, expect, it } from "vitest";
import { MIN_SECRET_LENGTH, resolveAuthConfig, safeNext } from "./config";

const SECRET = "x".repeat(MIN_SECRET_LENGTH);

describe("auth config", () => {
  it("uses development sign-in only without AUTH_SECRET and outside production", () => {
    expect(resolveAuthConfig({ NODE_ENV: "development" })).toMatchObject({ devSignIn: true, problems: [] });
    expect(resolveAuthConfig({ NODE_ENV: "development", AUTH_SECRET: SECRET })).toMatchObject({ devSignIn: false, secret: SECRET, problems: [] });
    const prod = resolveAuthConfig({ NODE_ENV: "production" });
    expect(prod).toMatchObject({ devSignIn: false, secret: null });
    expect(prod.problems.join(" ")).toMatch(/AUTH_SECRET is not set/);
  });

  it("has a development secret only for the development sign-in, otherwise needs a long enough AUTH_SECRET", () => {
    expect(resolveAuthConfig({ NODE_ENV: "development" }).secret).toBeTruthy();
    const short = resolveAuthConfig({ NODE_ENV: "production", AUTH_SECRET: "short" });
    expect(short.secret).toBeNull();
    expect(short.problems.join(" ")).toMatch(/at least 32/);
    const shortDev = resolveAuthConfig({ NODE_ENV: "development", AUTH_SECRET: "short" });
    expect(shortDev).toMatchObject({ secret: null, devSignIn: false });
    expect(resolveAuthConfig({ NODE_ENV: "production", AUTH_SECRET: ` ${SECRET} ` })).toMatchObject({
      secret: SECRET,
      production: true,
      problems: [],
    });
  });

  it("takes a coach setup code only when it is long enough to be secret", () => {
    expect(resolveAuthConfig({ AUTH_SECRET: SECRET }).coachSetupCode).toBeNull();
    expect(resolveAuthConfig({ AUTH_SECRET: SECRET, COACH_SETUP_CODE: " pick-a-long-code " }).coachSetupCode).toBe("pick-a-long-code");
    const short = resolveAuthConfig({ AUTH_SECRET: SECRET, COACH_SETUP_CODE: "short" });
    expect(short.coachSetupCode).toBeNull();
    expect(short.problems.join(" ")).toMatch(/COACH_SETUP_CODE must be at least 12/);
  });
});

describe("return paths", () => {
  it("only returns to a path on this site", () => {
    expect(safeNext("/players/joel")).toBe("/players/joel");
    const bad = [undefined, null, "", "https://evil.example", "//evil.example", "/\\evil.example", "/sign-in?next=/x"];
    const browserStripped = ["/\t/evil.example", "/\n/evil", "/\r/evil", "/ /evil", "/\u0000/evil", "/\x7f/evil"];
    for (const next of [...bad, ...browserStripped]) {
      expect(safeNext(next), JSON.stringify(next)).toBe("/");
    }
  });
});
