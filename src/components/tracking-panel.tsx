"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import type { TrackingRunInfo } from "@/tracking/types";
import { TrackingUpload } from "./tracking-upload";
import { btn, btnDanger, btnPrimary, field } from "./ui";

export interface TrackingState {
  coach: boolean;
  /** Whether the server can import from the tracker service (TRACKER_URL and TRACKER_API_TOKEN set). */
  canImport: boolean;
  run: TrackingRunInfo | null;
}

interface Props {
  filmId: string;
  state: TrackingState;
  show: boolean;
  onShow: (show: boolean) => void;
  onChange: (state: TrackingState) => void;
}

/** Coach sign-in, import and sync for a film's tracking. Rendered only while tracking is enabled. */
export function TrackingPanel({ filmId, state, show, onShow, onChange }: Props) {
  const [passcode, setPasscode] = useState("");
  const [jobId, setJobId] = useState("");
  const [offset, setOffset] = useState(state.run ? String(state.run.youtubeOffsetSec) : "0");
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  const signIn = () =>
    run(async () => {
      await api("/api/coach/session", { body: { passcode } });
      // Reload so the server renders the coach's view with this film's tracking.
      window.location.reload();
    });

  const signOut = () =>
    run(async () => {
      await api("/api/coach/session", { method: "DELETE" });
      window.location.reload();
    });

  const importJob = () =>
    run(async () => {
      setImporting(true);
      const { run: imported } = await api<{ run: TrackingRunInfo }>(`/api/films/${filmId}/tracking`, { body: { jobId } });
      setOffset(String(imported.youtubeOffsetSec));
      onChange({ ...state, run: imported });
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
      onChange({ ...state, run: null });
    });

  return (
    <details className="rounded-xl border border-line bg-surface p-3 text-sm" open={!state.coach ? undefined : !state.run}>
      <summary className="cursor-pointer font-semibold text-ink">
        Player tracking
        <span className="ml-2 font-normal text-soft">
          {!state.coach ? "coach only" : state.run ? `${state.run.trackCount} tracks` : "not imported"}
        </span>
      </summary>
      <div className="mt-3 space-y-3">
        {error && (
          <p role="alert" className="rounded-lg bg-negative-bg p-2 text-negative">
            {error}
          </p>
        )}

        {!state.coach && (
          <form
            className="flex flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void signIn();
            }}
          >
            <label className="sr-only" htmlFor="coach-passcode">
              Coach passcode
            </label>
            <input
              id="coach-passcode"
              type="password"
              autoComplete="current-password"
              className={`${field} max-w-60`}
              placeholder="Coach passcode"
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
            />
            <button type="submit" className={btnPrimary} disabled={busy || !passcode}>
              Sign in
            </button>
          </form>
        )}

        {state.coach && !state.run && (
          <div className="space-y-3">
            <TrackingUpload
              filmId={filmId}
              disabled={busy}
              onBusy={setBusy}
              onUploaded={(uploaded) => {
                setOffset(String(uploaded.youtubeOffsetSec));
                onChange({ ...state, run: uploaded });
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
                <label className="text-soft" htmlFor="tracker-job">
                  Or by job id from the tracker service
                </label>
                <input
                  id="tracker-job"
                  className={`${field} max-w-72 font-mono`}
                  placeholder="trk_..."
                  value={jobId}
                  onChange={(e) => setJobId(e.target.value)}
                />
                <button type="submit" className={btn} disabled={busy || !jobId.trim()}>
                  {importing ? "Importing..." : "Import from tracker"}
                </button>
              </form>
            )}
          </div>
        )}

        {state.coach && state.run && (
          <div className="space-y-3">
            <p className="text-soft">
              {state.run.sourceName}, job <span className="font-mono">{state.run.jobId}</span>
              {state.run.sceneCuts.length > 0 && `, ${state.run.sceneCuts.length + 1} drone flights`}. Pause the video and click a box
              to name the player.
            </p>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={show} onChange={(e) => onShow(e.target.checked)} />
              Show tracked players when paused
            </label>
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
              <input
                id="tracking-offset"
                inputMode="decimal"
                className={`${field} max-w-28 font-mono`}
                value={offset}
                onChange={(e) => setOffset(e.target.value)}
                aria-describedby="tracking-offset-help"
              />
              <span className="text-soft">s</span>
              <button type="submit" className={btn} disabled={busy}>
                Save
              </button>
              <span id="tracking-offset-help" className="basis-full text-xs text-soft">
                YouTube time = file time + offset. If boxes trail the players, nudge it until they sit on them.
              </span>
            </form>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={btn} disabled={busy} onClick={() => void saveOffset(Number(offset) - 1 / state.run!.processFps)}>
                Boxes earlier
              </button>
              <button type="button" className={btn} disabled={busy} onClick={() => void saveOffset(Number(offset) + 1 / state.run!.processFps)}>
                Boxes later
              </button>
              <button type="button" className={btnDanger} disabled={busy} onClick={remove}>
                Remove tracking
              </button>
            </div>
          </div>
        )}

        {state.coach && (
          <button type="button" className="text-xs font-medium text-soft underline hover:text-ink" onClick={signOut} disabled={busy}>
            Sign out of coach mode
          </button>
        )}
      </div>
    </details>
  );
}
