import { describe, expect, it } from "vitest";
import { MIN_HELPER_TOKEN_LENGTH, resolveTrackingConfig } from "./config";

describe("tracking config", () => {
  it("is off unless TRACKING_ENABLED is true", () => {
    expect(resolveTrackingConfig({}).enabled).toBe(false);
    expect(resolveTrackingConfig({ TRACKING_ENABLED: "false" }).enabled).toBe(false);
    expect(resolveTrackingConfig({ TRACKING_ENABLED: " TRUE " }).enabled).toBe(true);
  });

  it("reads the optional tracker service", () => {
    expect(resolveTrackingConfig({ TRACKER_URL: "http://127.0.0.1:8765/", TRACKER_API_TOKEN: "t" })).toMatchObject({
      trackerUrl: "http://127.0.0.1:8765",
      trackerToken: "t",
    });
  });

  it("turns the helper on only with a long enough TRACKER_HELPER_TOKEN", () => {
    expect(resolveTrackingConfig({})).toMatchObject({ helperToken: null, helperProblem: null });
    const long = "h".repeat(MIN_HELPER_TOKEN_LENGTH);
    expect(resolveTrackingConfig({ TRACKER_HELPER_TOKEN: ` ${long} ` })).toMatchObject({ helperToken: long, helperProblem: null });
    const short = resolveTrackingConfig({ TRACKER_HELPER_TOKEN: "h".repeat(MIN_HELPER_TOKEN_LENGTH - 1) });
    expect(short.helperToken).toBeNull();
    expect(short.helperProblem).toMatch(/at least 32 characters/);
  });
});
