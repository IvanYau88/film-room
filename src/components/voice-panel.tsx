"use client";

import { useState } from "react";
import { describeEvent } from "@/agent/describe";
import type { AgentEvent } from "@/agent/types";
import type { Player } from "@/lib/types";
import type { SpeechProviderId } from "@/voice/provider";
import type { VoiceStatus } from "@/voice/use-voice-agent";
import { btn, field, MicIcon } from "./ui";

interface Props {
  status: VoiceStatus;
  error: string | null;
  interim: string;
  loadPercent: number | null;
  processing: number;
  heard: string[];
  activity: Array<{ id: number; event: AgentEvent }>;
  roster: Player[];
  provider: SpeechProviderId;
  /** Providers the reviewer can switch between; one entry hides the picker. */
  providers: Array<{ id: SpeechProviderId; label: string }>;
  /** Why speech cannot run in this browser, if it cannot. */
  unsupported: string | null;
  onSelectProvider: (id: SpeechProviderId) => void;
  onToggle: () => void;
  onSendText: (text: string) => void;
  onDismissError: () => void;
}

export function MicButton({
  status,
  loadPercent,
  disabled,
  onToggle,
  compact,
}: {
  status: VoiceStatus;
  loadPercent: number | null;
  disabled?: boolean;
  onToggle: () => void;
  compact?: boolean;
}) {
  const on = status === "listening";
  const busy = status === "loading";
  const label = busy
    ? loadPercent === null
      ? "Loading model..."
      : `Loading model ${loadPercent}%`
    : status === "connecting"
      ? "Connecting..."
      : on
        ? compact
          ? "Stop"
          : "Stop listening"
        : compact
          ? "Voice"
          : "Start voice tagging";
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={on}
      disabled={status === "connecting" || (disabled && status === "idle")}
      title={busy ? "Cancel loading" : "Toggle voice tagging (M)"}
      className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-3.5 text-sm font-semibold transition-colors disabled:opacity-60 ${
        on ? "bg-negative text-white" : busy ? "border border-line bg-surface text-ink hover:bg-surface-2" : "bg-turf text-turf-ink hover:opacity-90"
      }`}
    >
      <span className="relative grid place-items-center">
        {on && <span aria-hidden className="absolute size-7 animate-ping rounded-full bg-white/30 motion-reduce:animate-none" />}
        <MicIcon className="relative size-4" />
      </span>
      <span className="tnum">{label}</span>
    </button>
  );
}

export function VoicePanel({
  status,
  error,
  interim,
  loadPercent,
  processing,
  heard,
  activity,
  roster,
  provider,
  providers,
  unsupported,
  onSelectProvider,
  onToggle,
  onSendText,
  onDismissError,
}: Props) {
  const [text, setText] = useState("");
  const nameOf = (id: string) => roster.find((p) => p.id === id)?.name;
  const listening = status === "listening";
  const loading = status === "loading";
  const idle = status === "idle";

  return (
    <section aria-label="Voice tagging" className="rounded-xl border border-line bg-surface p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold">Voice tagging</h2>
          <p className="text-sm text-soft">
            {listening
              ? "Listening. Talk about a play, name the player, and a clip is drafted for you."
              : "Talk through the film and clips are drafted for you to confirm. The agent only hears you, not the video."}
          </p>
        </div>
        <MicButton status={status} loadPercent={loadPercent} disabled={unsupported !== null} onToggle={onToggle} />
      </div>

      {providers.length > 1 && (
        <label className="mt-3 flex flex-wrap items-center gap-2 text-sm">
          <span className="text-soft">Speech recognition</span>
          <select
            className="min-h-10 rounded-lg border border-line bg-surface px-2.5 text-sm text-ink disabled:opacity-50"
            value={provider}
            disabled={!idle}
            onChange={(e) => onSelectProvider(e.target.value as SpeechProviderId)}
          >
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
      )}

      {unsupported && (
        <p role="status" className="mt-3 rounded-lg bg-coaching-bg p-2.5 text-sm text-coaching">
          {unsupported}
        </p>
      )}

      {loading && (
        <div className="mt-3 text-sm" aria-live="polite">
          <p className="text-soft">
            {loadPercent === null
              ? "Preparing the speech model..."
              : "Downloading the speech model. This happens once; your browser keeps it for next time."}
          </p>
          <div
            role="progressbar"
            aria-label="Speech model download"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={loadPercent ?? undefined}
            className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-2"
          >
            <div
              className={`h-full rounded-full bg-turf transition-[width] ${loadPercent === null ? "w-1/3 animate-pulse motion-reduce:animate-none" : ""}`}
              style={loadPercent === null ? undefined : { width: `${loadPercent}%` }}
            />
          </div>
        </div>
      )}

      {error && (
        <div role="alert" className="mt-3 flex items-start justify-between gap-3 rounded-lg bg-negative-bg p-2.5 text-sm text-negative">
          <span>{error}</span>
          <button type="button" className="font-semibold underline" onClick={onDismissError}>
            Dismiss
          </button>
        </div>
      )}

      {(listening || interim || heard.length > 0) && (
        <div className="mt-3 rounded-lg bg-surface-2 p-2.5 text-sm" aria-live="polite">
          {heard.slice(-2).map((h, i) => (
            <p key={i} className="text-soft">
              Heard: {h}
            </p>
          ))}
          {interim && <p className="italic">{interim}</p>}
          {listening && !interim && heard.length === 0 && <p className="text-soft">Say something about the play you just watched...</p>}
          {processing > 0 && <p className="mt-1 font-medium text-turf">Working on it...</p>}
        </div>
      )}

      <p className="mt-3 text-xs text-soft">
        Voice commands: &ldquo;undo&rdquo;, &ldquo;make that clip longer&rdquo;, &ldquo;mark that for Josh&rdquo;.
      </p>

      <form
        className="mt-3 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) {
            onSendText(text.trim());
            setText("");
          }
        }}
      >
        <input
          className={field}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Or type it: Josh cut deep early, great timing."
          aria-label="Type a comment instead of speaking"
        />
        <button type="submit" className={btn} disabled={!text.trim() || processing > 0}>
          Send
        </button>
      </form>

      {activity.length > 0 && (
        <ul className="mt-3 space-y-1.5" aria-live="polite" aria-label="Agent activity">
          {activity.map(({ id, event }) => (
            <li key={id} className="rounded-lg border border-line px-2.5 py-1.5 text-sm">
              {describeEvent(event, nameOf)}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
