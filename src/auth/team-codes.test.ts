import { describe, expect, it } from "vitest";
import { groupsOfFour, normalizeInviteCode } from "./code-format";
import { INVITE_LENGTH, isInviteCode, newInviteCode, roleForCode } from "./team-codes";

const SETUP = "coach-setup-code-2026";

describe("team codes", () => {
  it("make long random invite codes from an unambiguous alphabet", () => {
    const code = newInviteCode();
    expect(code).toMatch(new RegExp(`^[2-9A-HJKMNP-Z]{${INVITE_LENGTH}}$`));
    expect(newInviteCode()).not.toBe(code);
  });

  it("accept an invite however it is typed", () => {
    const invite = "ABCDEFGHJKMN";
    expect(groupsOfFour(invite)).toBe("ABCD-EFGH-JKMN");
    expect(normalizeInviteCode(" abcd-efgh jkmn ")).toBe(invite);
    expect(isInviteCode("abcd-efgh-jkmn", invite)).toBe(true);
    expect(isInviteCode("ABCD-EFGH-JKMP", invite)).toBe(false);
    expect(isInviteCode("ABCDEFGHJKMN", null)).toBe(false);
  });

  it("give coach for the setup code, player for the invite, nothing otherwise", () => {
    expect(roleForCode(` ${SETUP} `, "ABCDEFGHJKMN", SETUP)).toBe("coach");
    expect(roleForCode("abcd-efgh-jkmn", "ABCDEFGHJKMN", SETUP)).toBe("player");
    expect(roleForCode(SETUP.toUpperCase(), "ABCDEFGHJKMN", SETUP)).toBeNull();
    expect(roleForCode("wrong", "ABCDEFGHJKMN", SETUP)).toBeNull();
    expect(roleForCode("", "ABCDEFGHJKMN", SETUP)).toBeNull();
    expect(roleForCode(SETUP, null, null)).toBeNull();
  });
});
