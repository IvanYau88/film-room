"use client";

import { useState } from "react";
import { useApi } from "@/hooks/use-load";
import { formatTime } from "@/lib/clip-range";
import { hiddenReasonText } from "@/tracking/hidden";
import { api } from "@/lib/api";
import { isRequestActive, type HiddenTrack, type TrackingRequestState, type TrackingRunInfo } from "@/tracking/types";
import { TrackingRequest } from "./tracking-request";
import { throwsMissing, trackingSummary } from "./tracking-summary";
import { TrackingUpload } from "./tracking-upload";
import { overlayShapeSetting, type OverlayShape } from "./overlay-shape";
import { useStoredSetting } from "./stored-setting";
import { Button } from "@/components/ui/button";
import { Input, NativeSelect } from "@/components/ui/input";

export interface TrackingState {
  /** Whether the server can import from the tracker service (TRACKER_URL and TRACKER_API_TOKEN set). */
  canImport: boolean;
  run: TrackingRunInfo | null;
  /** The tracking helper (`TRACKER_HELPER_TOKEN`): the film's latest "Track this film" request, and whether the helper is running. */
  helper: { enabled: boolean; problem: string | null } & TrackingRequestState;
}

interface Props {
  filmId: string;
  state: TrackingState;
  show: boolean;
  onShow: (show: boolean) => void;
  /** People off the field at a moment (sideline, bench) are left off the video unless this is on. */
  showOffField?: boolean;
  onShowOffField?: (show: boolean) => void;
  onChange: (state: TrackingState) => void;
}

/** Import and sync for a film's tracking. Rendered only for the coach, while tracking is enabled. */
export function TrackingPanel({ filmId, state, show, onShow, showOffField = false, onShowOffField, onChange }: Props) {
  const [jobId, setJobId] = useState("");
  const [offset, setOffset] = useState(state.run ? String(state.run.youtubeOffsetSec) : "0");
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deliveredRunId, setDeliveredRunId] = useState<string | null>(null);
  const [carried, setCarried] = useState<TrackingRunInfo["carriedNames"] | null>(null);

  const [shape, setShape] = useStoredSetting(overlayShapeSetting, "outlines");
  const [showHidden, setShowHidden] = useState(false);
  const runId = state.run?.id;
  const hiddenCount = state.run?.hiddenTracks.length ?? 0;
  // Read when the list is open, and again whenever a track is hidden or put back.
  const hiddenList = useApi<{ hidden: HiddenTrack[] }>(showHidden && runId ? `/api/films/${filmId}/tracking/hidden` : null, {
    version: `${runId}:${hiddenCount}`,
    failure: "Could not load hidden tracks",
    keep: true,
  });
  const hidden = hiddenList.data?.hidden ?? [];
  const setHidden = (list: HiddenTrack[]) => hiddenList.set({ hidden: list });

  const suggested = hidden.filter((h) => h.reason !== "coach").length;
  const restoreAllSuggested = () =>
    run(async () => {
      const res = await api<{ hiddenTracks: number[]; hidden: HiddenTrack[] }>(`/api/films/${filmId}/tracking/hidden`, {
        method: "PUT",
        body: { restoreOffField: true },
      });
      setHidden(res.hidden);
      onChange({ ...state, run: { ...state.run!, hiddenTracks: res.hiddenTracks } });
    });

  const restore = (trackId: number) =>
    run(async () => {
      const res = await api<{ hiddenTracks: number[]; hidden: HiddenTrack[] }>(`/api/films/${filmId}/tracking/hidden`, {
        method: "PUT",
        body: { trackId, hidden: false },
      });
      setHidden(res.hidden);
      onChange({ ...state, run: { ...state.run!, hiddenTracks: res.hiddenTracks } });
    });

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
      setImporting(false);
    }
  }

  const helperState: TrackingRequestState = { request: state.helper.request, helperOnline: state.helper.helperOnline };
  const requestActive = helperState.request !== null && isRequestActive(helperState.request.status);

  /** A run from anywhere but a request replaces the film's run, and the finished request no longer speaks for it. */
  const setRun = (next: TrackingRunInfo | null) =>
    onChange({ ...state, run: next, helper: { ...state.helper, request: requestActive ? state.helper.request : null } });

  const importJob = () =>
    run(async () => {
      setImporting(true);
      const { run: imported } = await api<{ run: TrackingRunInfo }>(`/api/films/${filmId}/tracking`, { body: { jobId } });
      setOffset(String(imported.youtubeOffsetSec));
      setRun(imported);
      onShow(true);
    });

  const saveOffset = (value: number) =>
    run(async () => {
      const { run: updated } = await api<{ run: TrackingRunInfo }>(`/api/films/${filmId}/tracking`, {
        method: "PATCH",
        body: { youtubeOffsetSec: value },
      });
      setOffset(String(updated.youtubeOffsetSec));
      onChange({ ...state, run: updated });
    });

  const remove = () =>
    run(async () => {
      if (!window.confirm("Remove this film's tracking and every player name given to it?")) return;
      await api(`/api/films/${filmId}/tracking`, { method: "DELETE" });
      setRun(null);
    });

  return (
    <details data-fold="player-tracking" className="panel rounded-xl p-3 text-sm" open={!state.run || requestActive || helperState.request?.status === "failed" || throwsMissing(helperState.request, state.run)}>
      <summary className="cursor-pointer font-semibold text-foreground">
        Player tracking
        <span className="ml-2 font-normal text-muted-foreground">
          {trackingSummary(state.run, helperState.request, deliveredRunId)}
        </span>
      </summary>
      <div className="mt-3 space-y-3">
        {(error ?? hiddenList.error) && (
          <p role="alert" className="rounded-lg bg-negative-bg p-2 text-negative">
            {error ?? hiddenList.error}
          </p>
        )}

        {(state.helper.enabled || state.helper.problem) && (
          <TrackingRequest
            filmId={filmId}
            run={state.run}
            disabled={busy}
            state={helperState}
            problem={state.helper.problem}
            onState={(next) => onChange({ ...state, helper: { ...state.helper, ...next } })}
            onDelivered={(delivered, next) => {
              setOffset(String(delivered.youtubeOffsetSec));
              setDeliveredRunId(delivered.id);
              onChange({ ...state, run: delivered, helper: { ...state.helper, ...next } });
              onShow(true);
            }}
          />
        )}

        {!state.run && !requestActive && (
          <div className="space-y-3">
            <TrackingUpload
              filmId={filmId}
              quiet={state.helper.enabled}
              disabled={busy}
              onBusy={setBusy}
              onUploaded={(uploaded) => {
                setOffset(String(uploaded.youtubeOffsetSec));
                setRun(uploaded);
                onShow(true);
              }}
            />
            {state.canImport && (
              <form
                className="flex flex-wrap items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void importJob();
                }}
              >
                <label className="text-muted-foreground" htmlFor="tracker-job">
                  Or by job id from the tracker service
                </label>
                <Input
                  id="tracker-job"
                  className="max-w-72 font-mono"
                  placeholder="trk_..."
                  value={jobId}
                  onChange={(e) => setJobId(e.target.value)}
                />
                <Button variant="outline" type="submit" disabled={busy || !jobId.trim()}>
                  {importing ? "Importing..." : "Import from tracker"}
                </Button>
              </form>
            )}
          </div>
        )}

        {state.run && (
          <div className="space-y-3">
            <p className="text-muted-foreground">
              {state.run.sourceName}, job <span className="font-mono">{state.run.jobId}</span>
              {state.run.sceneCuts.length > 0 && `, ${state.run.sceneCuts.length + 1} drone flights`}. Pause the video and click a box
              to name the player.
              {state.run.offFieldTracks > 0 && (
                <>
                  {" "}
                  The tracker tagged {state.run.offFieldTracks} tracks as people off the field (bench, bags, another field) and
                  hid them; &ldquo;Show hidden&rdquo; lists them with a Restore button.
                </>
              )}
            </p>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={show} onChange={(e) => onShow(e.target.checked)} />
              Show tracked players when paused
            </label>
            <label
              className="flex items-center gap-2"
              title="Outlines follow each person's shape. Films tracked before outlines existed show boxes until they are tracked again."
            >
              Draw players as
              <NativeSelect
                className="w-auto"
                value={shape}
                onChange={(e) => setShape(e.target.value as OverlayShape)}
              >
                <option value="outlines">Outlines</option>
                <option value="boxes">Boxes</option>
              </NativeSelect>
            </label>
            {onShowOffField && (
              <label className="flex items-center gap-2" title="Where the field is mapped, people off it (sideline, bench, the next line) are left off the video and out of the numbers">
                <input type="checkbox" checked={showOffField} onChange={(e) => onShowOffField(e.target.checked)} />
                Show people off the field
              </label>
            )}
            {hiddenCount > 0 && (
              <div className="space-y-2">
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} />
                  Show hidden ({hiddenCount})
                </label>
                {showHidden && (
                  <>
                    {suggested > 0 && (
                      <Button variant="outline" type="button" disabled={busy} onClick={() => void restoreAllSuggested()}>
                        Restore all {suggested} the tracker tagged
                      </Button>
                    )}
                    <ul className="max-h-72 space-y-1 overflow-y-auto" aria-label="Hidden tracks">
                      {hidden.map((h) => (
                        <li key={h.trackId} className="flex items-center justify-between gap-2 rounded-lg bg-muted px-2 py-1">
                          <span>
                            Box at
                            <span className="ml-1 text-muted-foreground">
                              {formatTime(h.startSec)} - {formatTime(h.endSec)}
                            </span>
                            <span className="block text-xs text-muted-foreground">{hiddenReasonText(h.reason)}</span>
                          </span>
                          <Button variant="outline" type="button" disabled={busy} onClick={() => void restore(h.trackId)}>
                            Restore
                          </Button>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
            )}
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const value = Number(offset);
                if (Number.isFinite(value)) void saveOffset(value);
              }}
            >
              <label htmlFor="tracking-offset" className="font-medium">
                Sync offset
              </label>
              <Input
                id="tracking-offset"
                inputMode="decimal"
                className="max-w-28 font-mono"
                value={offset}
                onChange={(e) => setOffset(e.target.value)}
                aria-describedby="tracking-offset-help"
              />
              <span className="text-muted-foreground">s</span>
              <Button variant="outline" type="submit" disabled={busy}>
                Save
              </Button>
              <span id="tracking-offset-help" className="basis-full text-xs text-muted-foreground">
                YouTube time = file time + offset. If boxes trail the players, nudge it until they sit on them.
              </span>
            </form>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" type="button" disabled={busy} onClick={() => void saveOffset(Number(offset) - 1 / state.run!.processFps)}>
                Boxes earlier
              </Button>
              <Button variant="outline" type="button" disabled={busy} onClick={() => void saveOffset(Number(offset) + 1 / state.run!.processFps)}>
                Boxes later
              </Button>
              <Button variant="destructive"
                type="button"
               
                disabled={busy || requestActive}
                title={requestActive ? "Cancel the tracking request first" : undefined}
                onClick={remove}
              >
                Remove tracking
              </Button>
            </div>
            {carried && (
              <p role="status" className="rounded-lg bg-muted p-2">
                Names moved to the new tracking where the boxes match: {carried.carried} named stretches
                {carried.unmatched > 0 && `; ${carried.unmatched} earlier names had no matching box and were left out, so check those players`}.
              </p>
            )}
            {!requestActive && (
              <div className="space-y-1">
                <p className="font-medium">Replace with a newer tracking of this film</p>
                <p className="text-xs text-muted-foreground">
                  Names, &ldquo;Not them&rdquo; answers and &ldquo;Not a player&rdquo; marks move to the new boxes where they overlap the old ones.
                </p>
                <TrackingUpload
                  filmId={filmId}
                  quiet
                  disabled={busy}
                  onBusy={setBusy}
                  onUploaded={(uploaded) => {
                    setOffset(String(uploaded.youtubeOffsetSec));
                    setCarried(uploaded.carriedNames ?? null);
                    setRun(uploaded);
                    onShow(true);
                  }}
                />
              </div>
            )}
          </div>
        )}

      </div>
    </details>
  );
}
