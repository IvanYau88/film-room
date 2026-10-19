"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentEvent } from "@/agent/types";
import { api } from "@/lib/api";
import { completeMark, formatTime } from "@/lib/clip-range";
import type { Clip, Film, Player } from "@/lib/types";
import type { SpeechConfig } from "@/voice/config";
import { useVoiceAgent, type TurnResult } from "@/voice/use-voice-agent";
import { ClipCard } from "./clip-card";
import { ClipEditor, type ClipFormValue, type ClipPatch } from "./clip-editor";
import { FilmHeader } from "./film-header";
import { Timeline } from "./timeline";
import { btn, btnPrimary } from "./ui";
import { MicButton, VoicePanel } from "./voice-panel";
import { YouTubePlayer, type PlayerHandle } from "./youtube-player";

interface Props {
  film: Film;
  initialClips: Clip[];
  roster: Player[];
  speech: SpeechConfig;
}

const byStart = (a: Clip, b: Clip) => a.startSec - b.startSec || a.createdAt.localeCompare(b.createdAt);

export function ReviewClient({ film: initialFilm, initialClips, roster, speech }: Props) {
  const playerRef = useRef<PlayerHandle>(null);
  const [film, setFilm] = useState(initialFilm);
  const [clips, setClips] = useState(initialClips);
  const [nowSec, setNowSec] = useState(0);
  const [durationSec, setDurationSec] = useState(film.durationSec ?? 0);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [markStart, setMarkStart] = useState<number | null>(null);
  const [composer, setComposer] = useState<{ start: number; end: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activity, setActivity] = useState<Array<{ id: number; event: AgentEvent }>>([]);
  const activityId = useRef(0);
  const savedDuration = useRef(film.durationSec !== null);

  const getTime = useCallback(() => playerRef.current?.getTime() ?? 0, []);

  const showEvents = useCallback((events: AgentEvent[]) => {
    const fresh = events.map((event) => ({ id: ++activityId.current, event }));
    setActivity((a) => [...fresh.reverse(), ...a].slice(0, 4));
  }, []);

  const onTurn = useCallback(
    ({ events, clips: next }: TurnResult) => {
      setClips(next);
      showEvents(events);
    },
    [showEvents],
  );

  const voice = useVoiceAgent({ filmId: film.id, roster, speech, getVideoTime: getTime, onTurn });
  const { status: voiceStatus, start: startVoice, stop: stopVoice } = voice;
  const toggleVoice = useCallback(
    () => (voiceStatus === "idle" ? void startVoice() : stopVoice()),
    [voiceStatus, startVoice, stopVoice],
  );

  const providers = useMemo(
    () => [
      { id: "whisper" as const, label: "In-browser Whisper (free)" },
      ...(speech.deepgramAvailable ? [{ id: "deepgram" as const, label: "Deepgram" }] : []),
    ],
    [speech.deepgramAvailable],
  );

  const pending = useMemo(() => clips.filter((c) => c.status === "pending").sort(byStart), [clips]);
  const accepted = useMemo(() => clips.filter((c) => c.status === "accepted").sort(byStart), [clips]);

  async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  const replace = (clip: Clip) => setClips((cs) => cs.map((c) => (c.id === clip.id ? clip : c)));

  const playClip = useCallback((clip: Clip) => {
    setActiveId(clip.id);
    playerRef.current?.playClip({ start: clip.startSec, end: clip.endSec });
  }, []);

  const saveClip = (clip: Clip, patch: ClipPatch) =>
    run(async () => {
      const { clip: updated } = await api<{ clip: Clip }>(`/api/clips/${clip.id}`, { method: "PATCH", body: patch });
      replace(updated);
    });

  const acceptClip = (clip: Clip) => saveClip(clip, { status: "accepted", unresolved: [] });

  const deleteClip = (clip: Clip) =>
    run(async () => {
      await api(`/api/clips/${clip.id}`, { method: "DELETE" });
      setClips((cs) => cs.filter((c) => c.id !== clip.id));
      setActiveId((id) => (id === clip.id ? null : id));
    });

  const createClip = (value: ClipFormValue) =>
    run(async () => {
      const { clip } = await api<{ clip: Clip }>(`/api/films/${film.id}/clips`, { body: value });
      setClips((cs) => [...cs, clip]);
      setComposer(null);
      setMarkStart(null);
    });

  const markIn = useCallback(() => setMarkStart(getTime()), [getTime]);
  const markOut = useCallback(() => {
    const range = completeMark(markStart, getTime(), durationSec || null);
    setComposer({ start: range.start, end: range.end });
  }, [markStart, getTime, durationSec]);

  // Hotkeys never fire while typing in a field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (el.closest("input, textarea, select, [contenteditable]")) return;
      // The timeline handles its own arrow keys when focused.
      if (el.getAttribute("role") === "slider" && e.key.startsWith("Arrow")) return;
      if (e.key === "s" || e.key === "S") markIn();
      else if (e.key === "e" || e.key === "E") markOut();
      else if (e.key === "m" || e.key === "M") toggleVoice();
      else if (e.key === " " && !el.closest("button, a")) {
        e.preventDefault();
        playerRef.current?.toggle();
      } else if (e.key === "ArrowLeft") playerRef.current?.seekTo(Math.max(0, getTime() - 5));
      else if (e.key === "ArrowRight") playerRef.current?.seekTo(getTime() + 5);
      else return;
      if (e.key.startsWith("Arrow")) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [markIn, markOut, toggleVoice, getTime]);

  const onReady = useCallback(
    (duration: number) => {
      setDurationSec(duration);
      if (!savedDuration.current && duration > 0) {
        savedDuration.current = true;
        api(`/api/films/${film.id}`, { method: "PATCH", body: { durationSec: duration } }).catch(() => {
          savedDuration.current = false;
        });
      }
    },
    [film.id],
  );

  const rangeLabel = (r: { start: number; end: number }) => `${formatTime(r.start)} - ${formatTime(r.end)}`;

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_26rem] lg:items-start xl:grid-cols-[minmax(0,1fr)_28rem]">
      <div className="min-w-0 space-y-4">
        <FilmHeader film={film} onChange={setFilm} />

        <div className="sticky top-0 z-20 -mx-4 space-y-2 bg-chalk px-4 pb-2 pt-2 sm:-mx-6 sm:px-6 lg:static lg:mx-0 lg:p-0">
          <YouTubePlayer ref={playerRef} videoId={film.youtubeId} onReady={onReady} onTick={(t) => setNowSec(t)} />
          <Timeline
            durationSec={durationSec}
            nowSec={nowSec}
            clips={clips}
            activeId={activeId}
            markStart={markStart}
            onSeek={(s) => playerRef.current?.seekTo(s)}
            onPlayClip={playClip}
          />
          <div className="flex flex-wrap items-center gap-2">
            <MicButton
              status={voice.status}
              loadPercent={voice.loadPercent}
              disabled={voice.unsupported !== null}
              onToggle={toggleVoice}
              compact
            />
            <button type="button" className={btn} onClick={markIn} title="Mark start (S)">
              Mark start
              <kbd className="hidden rounded border border-line px-1 font-mono text-xs text-soft sm:inline">S</kbd>
            </button>
            <button type="button" className={btnPrimary} onClick={markOut} title="Mark end and add a clip (E)">
              Mark end
              <kbd className="hidden rounded border border-turf-ink/40 px-1 font-mono text-xs sm:inline">E</kbd>
            </button>
            {markStart !== null && <span className="tnum font-mono text-sm text-soft">In at {formatTime(markStart)}</span>}
          </div>
        </div>

        <VoicePanel
          status={voice.status}
          error={voice.error}
          interim={voice.interim}
          loadPercent={voice.loadPercent}
          processing={voice.processing}
          heard={voice.heard}
          activity={activity}
          roster={roster}
          provider={voice.provider}
          providers={providers}
          unsupported={voice.unsupported}
          onSelectProvider={voice.selectProvider}
          onToggle={toggleVoice}
          onSendText={voice.sendText}
          onDismissError={voice.clearError}
        />

        <details className="hidden text-sm text-soft lg:block">
          <summary className="cursor-pointer font-medium text-ink">Keyboard shortcuts</summary>
          <p className="mt-1">
            S mark start, E mark end and add a clip, M toggle voice, Space play or pause, Left and Right skip 5 seconds.
          </p>
        </details>
      </div>

      <aside aria-label="Clips" className="min-w-0 space-y-4 lg:sticky lg:top-4 lg:max-h-[calc(100dvh-2rem)] lg:overflow-y-auto lg:pr-1">
        {error && (
          <p role="alert" className="rounded-lg bg-negative-bg p-2.5 text-sm text-negative">
            {error}
          </p>
        )}

        {composer && (
          <section aria-label="New clip" className="rounded-xl border-2 border-turf bg-surface p-3">
            <h2 className="mb-2 text-base font-semibold">New clip {rangeLabel(composer)}</h2>
            <ClipEditor
              initial={{ startSec: composer.start, endSec: composer.end, tag: "coaching", note: "", playerIds: [] }}
              roster={roster}
              getTime={getTime}
              saveLabel="Add clip"
              busy={busy}
              onSave={createClip}
              onCancel={() => {
                setComposer(null);
                setMarkStart(null);
              }}
            />
          </section>
        )}

        {pending.length > 0 && (
          <section aria-label="Drafts to review">
            <h2 className="mb-2 text-base font-semibold">
              Review drafts <span className="font-normal text-soft">({pending.length})</span>
            </h2>
            <ul className="space-y-2">
              {pending.map((c) => (
                <ClipCard
                  key={c.id}
                  clip={c}
                  roster={roster}
                  active={c.id === activeId}
                  busy={busy}
                  getTime={getTime}
                  onPlay={playClip}
                  onAccept={acceptClip}
                  onSave={saveClip}
                  onDelete={deleteClip}
                />
              ))}
            </ul>
          </section>
        )}

        <section aria-label="Saved clips">
          <h2 className="mb-2 text-base font-semibold">
            Clips <span className="font-normal text-soft">({accepted.length})</span>
          </h2>
          {accepted.length === 0 ? (
            <p className="rounded-xl border border-dashed border-line p-4 text-sm text-soft">
              No clips yet. Press S at the start of a play and E at the end, or turn on voice tagging and talk about what you see.
            </p>
          ) : (
            <ul className="space-y-2">
              {accepted.map((c) => (
                <ClipCard
                  key={c.id}
                  clip={c}
                  roster={roster}
                  active={c.id === activeId}
                  busy={busy}
                  getTime={getTime}
                  onPlay={playClip}
                  onSave={saveClip}
                  onDelete={deleteClip}
                />
              ))}
            </ul>
          )}
        </section>
      </aside>
    </div>
  );
}
