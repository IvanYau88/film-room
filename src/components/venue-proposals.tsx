"use client";

import { api } from "@/lib/api";
import { formatTime } from "@/lib/clip-range";
import type { FieldAnchor } from "@/tracking/field";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Venue matching (README "Venue matching"): upload `tracker venue-match`'s proposals, then check each one's
 * lines on the video and accept or reject it. Proposals map nothing until accepted.
 */
export function VenueProposals({
  filmId,
  proposals,
  preview,
  busy,
  onBusy,
  onError,
  onAnchors,
  onPreview,
}: {
  filmId: string;
  proposals: FieldAnchor[];
  preview: string | null;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onError: (error: string | null) => void;
  onAnchors: (anchors: FieldAnchor[]) => void;
  onPreview: (anchor: FieldAnchor | null) => void;
}) {
  const send = async (fn: () => Promise<{ anchors: FieldAnchor[] }>) => {
    onBusy(true);
    onError(null);
    try {
      onAnchors((await fn()).anchors);
    } catch (e) {
      onError(e instanceof Error ? e.message : "Could not save");
    } finally {
      onBusy(false);
    }
  };

  const upload = (file: File) =>
    send(async () => {
      let doc: unknown;
      try {
        doc = JSON.parse(await file.text());
      } catch {
        throw new Error(`${file.name} is not a proposals file from tracker venue-match`);
      }
      return api(`/api/films/${filmId}/tracking/field/proposals`, { body: doc });
    });

  const answer = (ids: string[], accept: boolean) => {
    if (preview && ids.includes(preview)) onPreview(null);
    return send(() => api(`/api/films/${filmId}/tracking/field/proposals`, { method: "PUT", body: { ids, accept } }));
  };

  // In film order; "sure" ones are those whose paint lined up well.
  const sorted = [...proposals].sort((a, b) => a.t - b.t);
  const sure = proposals.filter((p) => (p.match?.alignment ?? 0) >= 0.5);
  return (
    <div className="mt-3 border-t border-border pt-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">Proposed anchors</span>
        <label className={cn(buttonVariants({ variant: "outline" }), "cursor-pointer")}>
          Upload proposals
          <input
            type="file"
            accept="application/json,.json"
            className="hidden"
            disabled={busy}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void upload(f);
            }}
          />
        </label>
        {proposals.length > 0 && (
          <>
            <Button variant="outline" type="button" disabled={busy || sure.length === 0} onClick={() => void answer(sure.map((p) => p.id), true)}>
              Accept {sure.length} that line up well
            </Button>
            <button type="button" className="text-xs text-muted-foreground underline" disabled={busy} onClick={() => void answer(proposals.map((p) => p.id), false)}>
              Reject all
            </button>
          </>
        )}
      </div>
      {proposals.length === 0 ? (
        <p className="mt-1 text-xs text-muted-foreground">
          None yet. Fill in this film (above) sends them here; or upload a file from <code>tracker venue-match</code>. Each comes with its
          lines to check before it is used.
        </p>
      ) : (
        <ul className="mt-2 max-h-48 divide-y divide-border overflow-y-auto">
          {sorted.map((p) => (
            <li key={p.id} className={`flex items-center gap-3 py-1.5 ${preview === p.id ? "bg-coaching/10" : ""}`}>
              <button
                type="button"
                className="tnum font-mono text-primary underline"
                onClick={() => onPreview(p)}
                title="Go there and show this proposal's field lines"
              >
                {formatTime(p.t)}
              </button>
              <span className="text-muted-foreground">
                {p.match?.venue}: lines {Math.round((p.match?.alignment ?? 0) * 100)}%, {p.match?.inliers} points
              </span>
              <button type="button" className="ml-auto text-xs text-positive underline" disabled={busy} onClick={() => void answer([p.id], true)}>
                Accept
              </button>
              <button type="button" className="text-xs text-muted-foreground underline" disabled={busy} onClick={() => void answer([p.id], false)}>
                Reject
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
