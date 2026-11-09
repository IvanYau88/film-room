import { describe, expect, it } from "vitest";
import { resolveTrackingConfig } from "./config";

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
});
