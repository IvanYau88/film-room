"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentEvent, TimedWord } from "@/agent/types";
import { api } from "@/lib/api";
import type { Clip, Player } from "@/lib/types";
import { VideoClockLog } from "@/lib/video-clock";
import { buildDeepgramUrl, parseDeepgramMessage, toVideoWords } from "./deepgram";

export type VoiceStatus = "idle" | "connecting" | "listening";

export interface TurnResult {
  events: AgentEvent[];
  clips: Clip[];
}

interface Options {
  filmId: string;
  roster: Player[];
  getVideoTime: () => number;
  onTurn: (result: TurnResult) => void;
}

const CLOCK_SAMPLE_MS = 250;

function pickMimeType(): string | undefined {
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
  return candidates.find((t) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(t));
}

/**
 * Streams the microphone to Deepgram and hands each burst of speech, with word
 * times placed on the video clock, to the server-side agent.
 */
export function useVoiceAgent({ filmId, roster, getVideoTime, onTurn }: Options) {
  const [status, setStatus] = useState<VoiceStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [interim, setInterim] = useState("");
  const [processing, setProcessing] = useState(0);
  const [heard, setHeard] = useState<string[]>([]);

  const optionsRef = useRef({ filmId, roster, getVideoTime, onTurn });
  useEffect(() => {
    optionsRef.current = { filmId, roster, getVideoTime, onTurn };
  });

  const session = useRef<{
    ws: WebSocket;
    recorder: MediaRecorder;
    stream: MediaStream;
    sampler: ReturnType<typeof setInterval>;
    clock: VideoClockLog;
    buffer: TimedWord[];
  } | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());

  /** Turns run one at a time so the agent sees speech, and commands like "undo", in order. */
  const submit = useCallback((words: TimedWord[]) => {
    if (words.length === 0) return;
    setHeard((h) => [...h.slice(-4), words.map((w) => w.text).join(" ")]);
    setProcessing((n) => n + 1);
    queue.current = queue.current
      .then(async () => {
        const result = await api<TurnResult>("/api/agent/turn", {
          body: { filmId: optionsRef.current.filmId, words },
        });
        optionsRef.current.onTurn(result);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "The agent could not process that"))
      .finally(() => setProcessing((n) => n - 1));
  }, []);

  const flush = useCallback(() => {
    const s = session.current;
    if (!s || s.buffer.length === 0) return;
    submit(s.buffer.splice(0));
  }, [submit]);

  const stop = useCallback(() => {
    const s = session.current;
    if (!s) return;
    flush();
    session.current = null;
    clearInterval(s.sampler);
    if (s.recorder.state !== "inactive") s.recorder.stop();
    s.stream.getTracks().forEach((t) => t.stop());
    if (s.ws.readyState === WebSocket.OPEN) {
      s.ws.send(JSON.stringify({ type: "CloseStream" }));
      s.ws.close();
    }
    setInterim("");
    setStatus("idle");
  }, [flush]);

  const start = useCallback(async () => {
    if (session.current) return;
    setError(null);
    setStatus("connecting");
    let stream: MediaStream | undefined;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("This browser cannot use the microphone. Type your note instead.");
      const [{ token }, micStream] = await Promise.all([
        api<{ token: string }>("/api/voice/token", { method: "POST", body: {} }),
        navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }),
      ]);
      stream = micStream;
      const mic = micStream;

      const ws = new WebSocket(buildDeepgramUrl(optionsRef.current.roster.map((p) => p.name)), ["bearer", token]);
      const clock = new VideoClockLog();
      const mimeType = pickMimeType();
      const recorder = new MediaRecorder(mic, mimeType ? { mimeType } : undefined);
      let t0 = 0;
      const sample = () => clock.add((performance.now() - t0) / 1000, optionsRef.current.getVideoTime());

      ws.onopen = () => {
        t0 = performance.now();
        sample();
        recorder.ondataavailable = (e) => {
          if (e.data.size > 0 && ws.readyState === WebSocket.OPEN) ws.send(e.data);
        };
        recorder.start(CLOCK_SAMPLE_MS);
        const sampler = setInterval(() => {
          sample();
          clock.prune((performance.now() - t0) / 1000 - 60);
        }, CLOCK_SAMPLE_MS);
        session.current = { ws, recorder, stream: mic, sampler, clock, buffer: [] };
        setStatus("listening");
      };
      ws.onmessage = (msg) => {
        const s = session.current;
        if (!s || typeof msg.data !== "string") return;
        const event = parseDeepgramMessage(msg.data);
        if (event.type === "final") {
          s.buffer.push(...toVideoWords(event.words, s.clock));
          setInterim("");
        } else if (event.type === "interim") setInterim(event.transcript);
        else if (event.type === "utteranceEnd") flush();
      };
      ws.onerror = () => setError("Lost the connection to speech-to-text.");
      ws.onclose = () => {
        if (session.current?.ws === ws) stop();
        else if (!session.current) {
          mic.getTracks().forEach((t) => t.stop());
          setStatus("idle");
        }
      };
    } catch (e) {
      stream?.getTracks().forEach((t) => t.stop());
      setStatus("idle");
      setError(e instanceof DOMException && e.name === "NotAllowedError" ? "Microphone access was blocked. Allow it in your browser settings." : e instanceof Error ? e.message : "Could not start the microphone");
    }
  }, [flush, stop]);

  /** Same pipeline without a microphone: typed notes are placed at the current video time. */
  const sendText = useCallback(
    (text: string) => {
      const t = optionsRef.current.getVideoTime();
      submit(text.split(/\s+/).filter(Boolean).map((w) => ({ text: w, start: t, end: t })));
    },
    [submit],
  );

  useEffect(() => stop, [stop]);

  return { status, error, interim, processing, heard, start, stop, sendText, clearError: () => setError(null) };
}
