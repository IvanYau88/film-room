"use client";

import { useEffect, useRef, useState } from "react";
import { usePollEffect } from "@/hooks/use-poll";
import { api } from "@/lib/api";
import { isRequestActive, type TrackingRequestInfo, type TrackingRequestState, type TrackingRunInfo } from "@/tracking/types";
import { percent, throwsMissing } from "./tracking-summary";
import { Button } from "@/components/ui/button";

/** How often the review screen asks for a request's progress while it is active. */
const POLL_MS = 3000;

interface Props {
  filmId: string;
  /** The film's current run, if any: a request that delivered is checked against it. */
  run: TrackingRunInfo | null;
  /** The panel is busy with another way in (a browser upload or import), so a request cannot start now. */
  disabled: boolean;
  state: TrackingRequestState;
  /** The server's complaint about the helper settings, shown instead of the button. */
  problem: string | null;
  onState: (state: TrackingRequestState) => void;
  /** A request finished: this is the film's new run, with the request's final state. */
  onDelivered: (run: TrackingRunInfo, state: TrackingRequestState) => void;
}

/** The one line saying where a request is. */
export function requestLine(request: TrackingRequestInfo, helperOnline: boolean, run: TrackingRunInfo | null): string {
  const note = request.message ? ` - ${request.message}` : "";
  if (request.stalled) {
    return "The helper stopped responding. It may be off or asleep; starting it again picks this request back up.";
  }
  switch (request.status) {
    case "queued":
      return helperOnline
        ? "Queued. The helper is online and will start in a moment."
        : "Queued. Waiting for the tracking helper on your PC, which has not checked in lately: is it running?";
    case "downloading":
      return `Downloading the film from YouTube...${percent(request.progress)}${note}`;
    case "tracking":
      return `Tracking...${percent(request.progress)}${note}`;
    case "uploading":
      return `Uploading the result...${percent(request.progress)}${note}`;
    case "ready":
      return throwsMissing(request, run)
        ? "Ready - throws were not included. Restart the tracking helper with the latest version and click Track again."
        : "Ready";
    case "failed":
      return `Tracking failed: ${request.error ?? "the helper gave no reason"}`;
    case "cancelled":
      return "Cancelled. The film's tracking is unchanged.";
  }
}

/** "Track this film": queue a request for the helper on the coach's PC, watch it, cancel it. */
export function TrackingRequest({ filmId, run, disabled, state, problem, onState, onDelivered }: Props) {
  const [busy, setBusy] = useState(false);
  const [includeThrows, setIncludeThrows] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { request, helperOnline } = state;
  const active = request !== null && isRequestActive(request.status);
  const hasRun = run !== null;

  // The poll outlives renders, so it reads the latest callbacks from refs.
  const latest = useRef({ onState, onDelivered });
  useEffect(() => {
    latest.current = { onState, onDelivered };
  });

  usePollEffect(() => {
    if (!active) return null;
    return async (isCurrent) => {
      try {
        const next = await api<TrackingRequestState>(`/api/films/${filmId}/tracking/request`);
        if (!isCurrent()) return null;
        if (next.request?.status === "ready") {
          // The run and the request's new state arrive together: two updates would overwrite each other.
          const { run } = await api<{ run: TrackingRunInfo | null }>(`/api/films/${filmId}/tracking`);
          if (!isCurrent()) return null;
          if (run) {
            latest.current.onDelivered(run, next);
            return null;
          }
        }
        latest.current.onState(next);
      } catch {
        // A passing network error: the next call asks again.
      }
      return POLL_MS;
    };
  }, [active, filmId]);

  async function act(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  const queue = () =>
    act(async () => {
      if (
        hasRun &&
        !window.confirm(
          "Track this film again? When it finishes, the new tracking replaces this film's tracking and every player name given to it. Until then the current tracking stays.",
        )
      ) {
        return;
      }
      onState(await api<TrackingRequestState>(`/api/films/${filmId}/tracking/request`, { method: "POST", body: { includeThrows } }));
    });

  const cancel = () =>
    act(async () => {
      onState(await api<TrackingRequestState>(`/api/films/${filmId}/tracking/request`, { method: "DELETE" }));
    });

  if (problem) {
    return (
      <p role="alert" className="rounded-lg bg-negative-bg p-2 text-negative">
        Tracking from here is off: {problem}
      </p>
    );
  }

  const working = request !== null && active && request.status !== "queued" && !request.stalled;
  return (
    <div className="space-y-2" aria-live="polite">
      {error && (
        <p role="alert" className="rounded-lg bg-negative-bg p-2 text-negative">
          {error}
        </p>
      )}
      {request && (
        <>
          <p
            role={request.status === "failed" ? "alert" : "status"}
            className={
              request.status === "failed" || throwsMissing(request, run)
                ? "rounded-lg bg-negative-bg p-2 text-negative"
                : request.status === "ready"
                  ? "font-medium text-positive"
                  : active
                    ? "font-medium text-foreground"
                    : "text-muted-foreground"
            }
          >
            {requestLine(request, helperOnline, run)}
          </p>
          {active && request.includeThrows && <p className="text-muted-foreground">Throws included: the helper also tracks the disc, which adds tracking time.</p>}
          {working && (
            <div
              role="progressbar"
              aria-label="Tracking progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={request.progress === null ? undefined : Math.round(request.progress * 100)}
              className="h-2 w-full max-w-md overflow-hidden rounded-full bg-muted"
            >
              <div
                className={`h-full rounded-full bg-primary transition-[width] duration-500 ${request.progress === null ? "animate-pulse" : ""}`}
                style={{ width: `${Math.round((request.progress ?? 1) * 100)}%` }}
              />
            </div>
          )}
        </>
      )}
      {active ? (
        <Button variant="outline" type="button" disabled={busy} onClick={() => void cancel()}>
          Cancel
        </Button>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant={hasRun ? "outline" : "default"} type="button" disabled={busy || disabled} onClick={() => void queue()}>
            {hasRun ? "Track again" : "Track this film"}
          </Button>
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={includeThrows} disabled={busy || disabled} onChange={(e) => setIncludeThrows(e.target.checked)} />
            Include throws
          </label>
          <span className="text-muted-foreground">
            {includeThrows ? "Also tracks the disc, which adds tracking time. " : ""}The helper on your PC downloads the film from YouTube, tracks it on its graphics card and uploads the result.
          </span>
        </div>
      )}
    </div>
  );
}
