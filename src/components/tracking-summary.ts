import { isRequestActive, type TrackingRequestInfo, type TrackingRunInfo } from "@/tracking/types";

export const percent = (progress: number | null) => (progress === null ? "" : ` ${Math.round(progress * 100)}%`);

/** The few words beside the panel's title while a request is active. */
export function requestSummary(request: TrackingRequestInfo): string {
  if (request.stalled) return "helper stopped responding";
  const pct = percent(request.progress);
  const throws = request.includeThrows ? ", with throws" : "";
  switch (request.status) {
    case "downloading":
      return `downloading${pct}${throws}`;
    case "tracking":
      return `tracking${pct}${throws}`;
    case "uploading":
      return `uploading${pct}${throws}`;
    default:
      return request.status === "failed" ? "last request failed" : request.status;
  }
}

/**
 * The words beside "Player tracking", shown whether the panel is open or not: the request while it is active
 * or failed, "Ready" with the track count for the run a request delivered while the screen was open, and
 * otherwise the film's run.
 */
export function trackingSummary(
  run: TrackingRunInfo | null,
  request: TrackingRequestInfo | null,
  deliveredRunId: string | null,
): string {
  if (request && (isRequestActive(request.status) || request.status === "failed")) return requestSummary(request);
  if (!run) return "not imported";
  if (request?.status === "ready" && run.id === deliveredRunId) return `Ready, ${run.trackCount} tracks`;
  return `${run.trackCount} tracks`;
}
