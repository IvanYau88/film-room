import { describe, expect, it } from "vitest";
import { PASSWORD_COST, hashPassword, normalizeUsername, passwordProblem, temporaryPassword, usernameProblem, verifyAccountPassword, verifyPassword } from "./passwords";

describe("password hashes", () => {
  it("verify the password they were made from, and nothing else", async () => {
    const hash = await hashPassword("correct horse battery", PASSWORD_COST);
    expect(hash).toMatch(/^\$scrypt\$ln=16,r=8,p=2\$[\w-]{22}\$[\w-]{43}$/);
    expect(await verifyPassword("correct horse battery", hash)).toBe(true);
    expect(await verifyPassword("correct horse batterY", hash)).toBe(false);
    expect(await verifyPassword("", hash)).toBe(false);
  });

  it("salt every hash", async () => {
    expect(await hashPassword("same password")).not.toBe(await hashPassword("same password"));
  });

  it("treat the same password typed in another Unicode form as the same", async () => {
    const hash = await hashPassword("café au lait");
    expect(await verifyPassword("café au lait", hash)).toBe(true);
  });

  it("never match a malformed or absurd hash", async () => {
    for (const bad of ["", "plain", "$scrypt$ln=16,r=8,p=2$abc", "$scrypt$ln=40,r=8,p=1$AAAA$AAAA", "$bcrypt$ln=16,r=8,p=2$AAAA$AAAA"]) {
      expect(await verifyPassword("anything", bad), bad).toBe(false);
    }
  });

  it("spend a hash on unknown usernames too, and refuse them", async () => {
    expect(await verifyAccountPassword("whatever", null)).toBe(false);
    expect(await verifyAccountPassword("hunter22!", await hashPassword("hunter22!"))).toBe(true);
  });
});

describe("usernames and passwords", () => {
  it("compare usernames without case or surrounding space", () => {
    expect(normalizeUsername("  Josh.B@Example.com ")).toBe("josh.b@example.com");
  });

  it("allow plain names and emails, not spaces or odd characters", () => {
    for (const ok of ["josh", "j_b-2", "josh@example.com", "a.b+c@d.io", "777"]) expect(usernameProblem(normalizeUsername(ok)), ok).toBeNull();
    for (const bad of ["jo", "jo sh", "-josh", ".josh", "josh!", "jösh", "x".repeat(255)]) expect(usernameProblem(bad), bad).not.toBeNull();
  });

  it("need at least 8 characters and at most 200", () => {
    expect(passwordProblem("1234567")).toMatch(/at least 8/);
    expect(passwordProblem("12345678")).toBeNull();
    expect(passwordProblem("x".repeat(201))).toMatch(/at most 200/);
  });

  it("make readable temporary passwords that pass the rules", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const p = temporaryPassword();
      expect(p).toMatch(/^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
      expect(passwordProblem(p)).toBeNull();
      seen.add(p);
    }
    expect(seen.size).toBe(50);
  });
});
