import { describe, expect, it } from "vitest";
import { bearerToken, helperTokenMatches } from "./helper-auth";

const TOKEN = "a-long-random-helper-token-0123456789";

describe("helper token", () => {
  it("reads a Bearer header", () => {
    expect(bearerToken(`Bearer ${TOKEN}`)).toBe(TOKEN);
    expect(bearerToken(`bearer   ${TOKEN} `)).toBe(TOKEN);
    expect(bearerToken(null)).toBeNull();
    expect(bearerToken("Basic abc")).toBeNull();
    expect(bearerToken("Bearer")).toBeNull();
    expect(bearerToken("Bearer a b")).toBeNull();
  });

  it("matches only the exact token", () => {
    expect(helperTokenMatches(TOKEN, `Bearer ${TOKEN}`)).toBe(true);
    expect(helperTokenMatches(TOKEN, null)).toBe(false);
    expect(helperTokenMatches(TOKEN, TOKEN)).toBe(false);
    expect(helperTokenMatches(TOKEN, `Bearer ${TOKEN}x`)).toBe(false);
    expect(helperTokenMatches(TOKEN, `Bearer ${TOKEN.slice(0, -1)}`)).toBe(false);
    expect(helperTokenMatches(TOKEN, `Bearer ${TOKEN.toUpperCase()}`)).toBe(false);
    expect(helperTokenMatches(TOKEN, "Bearer ")).toBe(false);
  });
});
