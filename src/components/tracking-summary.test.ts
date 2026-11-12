import { describe, expect, it } from "vitest";
import type { TrackingRequestInfo, TrackingRunInfo } from "@/tracking/types";
import { trackingSummary } from "./tracking-summary";

const run = { id: "run-1", trackCount: 6 } as TrackingRunInfo;
const request = (status: TrackingRequestInfo["status"], progress: number | null = null, includeThrows = false): TrackingRequestInfo =>
  ({ id: "req-1", status, includeThrows, progress, message: null, error: null, stalled: false, createdAt: "", finishedAt: null });

describe("trackingSummary", () => {
  it("follows an active request, then says Ready with the track count once it delivers", () => {
    expect(trackingSummary(null, request("queued"), null)).toBe("queued");
    expect(trackingSummary(null, request("tracking", 0.45), null)).toBe("tracking 45%");
    expect(trackingSummary(run, request("uploading", 0.5), null)).toBe("uploading 50%");
    expect(trackingSummary(run, request("ready", 1), "run-1")).toBe("Ready, 6 tracks");
  });

  it("says when a request includes throws", () => {
    expect(trackingSummary(null, request("tracking", 0.45, true), null)).toBe("tracking 45%, with throws");
  });

  it("shows a request delivered earlier, or a run from elsewhere, as just its tracks", () => {
    expect(trackingSummary(run, request("ready", 1), null)).toBe("6 tracks");
    expect(trackingSummary(run, request("ready", 1), "run-0")).toBe("6 tracks");
    expect(trackingSummary(run, request("cancelled"), null)).toBe("6 tracks");
    expect(trackingSummary(run, null, null)).toBe("6 tracks");
  });

  it("keeps a failure in view, and says when there is no tracking", () => {
    expect(trackingSummary(run, request("failed"), null)).toBe("last request failed");
    expect(trackingSummary(null, request("ready", 1), "run-1")).toBe("not imported");
    expect(trackingSummary(null, null, null)).toBe("not imported");
  });
});
