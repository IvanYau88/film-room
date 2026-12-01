"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { api } from "@/lib/api";
import type { FieldAnchor } from "@/tracking/field";
import { isRequestActive, type TrackingRequestState } from "@/tracking/types";
import { btn, btnPrimary } from "./ui";

/** How often an active fill-in is checked on. */
const POLL_MS = 5000;

/**
 * Fill in this film (README "Venue matching"): the tracking helper on the coach's PC matches every other
 * stretch of flight to the coach's anchors and sends proposals back. This starts it, follows it, and loads
 * the proposals into the panel when they arrive.
 */
export function FieldFill({
  filmId,
  anchorCount,
  onAnchors,
}: {
  filmId: string;
  anchorCount: number;
  onAnchors: (anchors: FieldAnchor[]) => void;
}) {
  const [state, setState] = useState<TrackingRequestState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = state?.request ?? null;
  const active = request ? isRequestActive(request.status) : false;
  const url = `/api/films/${filmId}/tracking/field/fill`;
  // The proposals arrived: load them into the panel (an event, so a new onAnchors does not restart polling).
  const loadProposals = useEffectEvent(async () => {
    const field = await api<{ anchors: FieldAnchor[] }>(`/api/films/${filmId}/tracking/field`);
    onAnchors(field.anchors);
  });

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wasActive = false;
    const poll = async () => {
      try {
        const next = await api<TrackingRequestState>(url);
        if (stop) return;
        setState(next);
        const nowActive = next.request ? isRequestActive(next.request.status) : false;
        // It just finished: the proposals are in the run now.
        if (wasActive && !nowActive && next.request?.status === "ready") await loadProposals();
        wasActive = nowActive;
        if (nowActive) timer = setTimeout(() => void poll(), POLL_MS);
      } catch {
        if (!stop) timer = setTimeout(() => void poll(), POLL_MS * 2);
      }
    };
    void poll();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
    // Restarted when a new request is queued (its id changes).
  }, [url, request?.id]);

  const send = async (method: "POST" | "DELETE") => {
    setBusy(true);
    setError(null);
    try {
      setState(await api<TrackingRequestState>(url, { method, body: method === "POST" ? {} : undefined }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not reach the site");
    } finally {
      setBusy(false);
    }
  };

  const status = !request
    ? null
    : request.status === "queued"
      ? state?.helperOnline
        ? "Waiting for the tracking helper"
        : "Queued: start the tracking helper on your PC (tracker agent) to work it"
      : request.status === "downloading"
        ? `Downloading the film${request.progress != null ? ` (${Math.round(request.progress * 100)}%)` : ""}`
        : request.status === "tracking"
          ? `Matching flights${request.progress != null ? ` (${Math.round(request.progress * 100)}%)` : ""}`
          : request.status === "ready"
            ? `Done: ${request.message ?? "proposals below"}`
            : request.status === "failed"
              ? `Failed: ${request.error ?? "no reason given"}`
              : request.status === "cancelled"
                ? "Cancelled"
                : null;

  return (
    <div className="mt-3 border-t border-line pt-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">Fill in this film</span>
        {active ? (
          <button type="button" className={btn} disabled={busy} onClick={() => void send("DELETE")}>
            Cancel
          </button>
        ) : (
          <button type="button" className={btnPrimary} disabled={busy || anchorCount === 0} onClick={() => void send("POST")}>
            Propose anchors for the other flights
          </button>
        )}
      </div>
      <p className="mt-1 text-xs text-soft">
        {anchorCount === 0
          ? "Anchor two or three frames from different flights first (cones work best). The tracking helper then matches every other flight of this film to them."
          : `The tracking helper matches every other flight of this film to your ${anchorCount} anchor${anchorCount === 1 ? "" : "s"}. Same night only: other films need their own anchors.`}
      </p>
      {status && (
        <p className={`mt-1 ${request?.status === "failed" ? "text-negative" : "text-soft"}`} role="status">
          {status}
          {request?.stalled ? " (the helper went quiet: is it still running?)" : ""}
        </p>
      )}
      {error && (
        <p className="mt-1 text-negative" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
