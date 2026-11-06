import { describe, expect, it } from "vitest";
import {
  COACH_SESSION_DAYS,
  createSessionToken,
  passcodeMatches,
  resolveTrackingConfig,
  verifySessionToken,
} from "./coach";

describe("tracking config", () => {
  it("is off unless both the flag and a passcode are set", () => {
    expect(resolveTrackingConfig({}).enabled).toBe(false);
    expect(resolveTrackingConfig({ TRACKING_ENABLED: "true" }).enabled).toBe(false);
    expect(resolveTrackingConfig({ COACH_PASSCODE: "pass" }).enabled).toBe(false);
    expect(resolveTrackingConfig({ TRACKING_ENABLED: "TRUE", COACH_PASSCODE: " pass " })).toMatchObject({
      enabled: true,
      passcode: "pass",
    });
  });

  it("reads the optional tracker service", () => {
    expect(resolveTrackingConfig({ TRACKER_URL: "http://127.0.0.1:8765/", TRACKER_API_TOKEN: "t" })).toMatchObject({
      trackerUrl: "http://127.0.0.1:8765",
      trackerToken: "t",
    });
  });
});

describe("coach session", () => {
  const now = Date.UTC(2026, 9, 31);

  it("accepts its own token until it expires", () => {
    const token = createSessionToken("pass", now);
    expect(verifySessionToken(token, "pass", now)).toBe(true);
    expect(verifySessionToken(token, "pass", now + (COACH_SESSION_DAYS - 1) * 86_400_000)).toBe(true);
    expect(verifySessionToken(token, "pass", now + (COACH_SESSION_DAYS + 1) * 86_400_000)).toBe(false);
  });

  it("rejects tokens signed with another passcode, tampered or malformed", () => {
    const token = createSessionToken("pass", now);
    expect(verifySessionToken(token, "other", now)).toBe(false);
    const [expiry, mac] = token.split(".");
    expect(verifySessionToken(`${Number(expiry) + 999999}.${mac}`, "pass", now)).toBe(false);
    for (const bad of [undefined, "", "abc", "1.2.3", `${expiry}.`, `x.${mac}`]) {
      expect(verifySessionToken(bad, "pass", now)).toBe(false);
    }
  });

  it("checks the passcode, ignoring surrounding spaces", () => {
    expect(passcodeMatches(" pass ", "pass")).toBe(true);
    expect(passcodeMatches("pas", "pass")).toBe(false);
    expect(passcodeMatches("", "pass")).toBe(false);
  });
});
