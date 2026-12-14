import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createEmailToken, emailProblem, normalizeEmail, readEmailToken, VERIFY_HOURS } from "./email";

const SECRET = "test-secret-test-secret-test-secret-0123";

describe("emails", () => {
  it("are stored trimmed and lowercased", () => {
    expect(normalizeEmail("  Sam@Example.COM ")).toBe("sam@example.com");
  });

  it("must look like an address", () => {
    expect(emailProblem("sam@example.com")).toBeNull();
    for (const bad of ["sam", "sam@", "sam@example", "sam smith@example.com", `${"a".repeat(250)}@example.com`]) expect(emailProblem(bad), bad).not.toBeNull();
  });
});

describe("confirmation links", () => {
  const id = randomUUID();
  const now = Date.UTC(2026, 11, 13);

  it("carry the account and the address", () => {
    expect(readEmailToken(createEmailToken(id, "sam@example.com", SECRET, now), SECRET, now)).toEqual({ accountId: id, email: "sam@example.com" });
  });

  it("expire after a day", () => {
    const token = createEmailToken(id, "sam@example.com", SECRET, now);
    expect(readEmailToken(token, SECRET, now + VERIFY_HOURS * 3600_000 - 1000)).not.toBeNull();
    expect(readEmailToken(token, SECRET, now + VERIFY_HOURS * 3600_000)).toBeNull();
  });

  it("refuse another secret, a changed address and junk", () => {
    const token = createEmailToken(id, "sam@example.com", SECRET, now);
    expect(readEmailToken(token, `${SECRET}x`, now)).toBeNull();
    const [, sig] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ a: id, e: "eve@example.com", x: now / 1000 + 3600 })).toString("base64url");
    expect(readEmailToken(`${forged}.${sig}`, SECRET, now)).toBeNull();
    for (const junk of [undefined, "", "abc", "a.b.c", `${token}.x`]) expect(readEmailToken(junk, SECRET, now)).toBeNull();
  });
});
