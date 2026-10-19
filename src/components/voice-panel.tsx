"use client";

import { useState } from "react";
import { describeEvent } from "@/agent/describe";
import type { AgentEvent } from "@/agent/types";
import type { Player } from "@/lib/types";
import type { VoiceStatus } from "@/voice/use-voice-agent";
import { btn, field, MicIcon } from "./ui";

interface Props {
  status: VoiceStatus;
  error: string | null;
  interim: string;
  processing: number;
  heard: string[];
  activity: Array<{ id: number; event: AgentEvent }>;
  roster: Player[];
  onToggle: () => void;
  onSendText: (text: string) => void;
  onDismissError: () => void;
}

export function MicButton({ status, onToggle, compact }: { status: VoiceStatus; onToggle: () => void; compact?: boolean }) {
  const on = status === "listening";
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={on}
      disabled={status === "connecting"}
      title="Toggle voice tagging (M)"
      className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-3.5 text-sm font-semibold transition-colors disabled:opacity-60 ${
        on ? "bg-negative text-white" : "bg-turf text-turf-ink hover:opacity-90"
      }`}
    >
      <span className="relative grid place-items-center">
        {on && <span aria-hidden className="absolute size-7 animate-ping rounded-full bg-white/30 motion-reduce:animate-none" />}
        <MicIcon className="relative size-4" />
      </span>
      {status === "connecting" ? "Connecting..." : on ? (compact ? "Stop" : "Stop listening") : compact ? "Voice" : "Start voice tagging"}
    </button>
  );
}

export function VoicePanel({ status, error, interim, processing, heard, activity, roster, onToggle, onSendText, onDismissError }: Props) {
  const [text, setText] = useState("");
  const nameOf = (id: string) => roster.find((p) => p.id === id)?.name;
  const listening = status === "listening";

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
        <MicButton status={status} onToggle={onToggle} />
      </div>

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
