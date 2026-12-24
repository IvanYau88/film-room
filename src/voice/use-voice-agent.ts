"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { splitTurns } from "@/agent/turns";
import type { AgentEvent, TimedWord } from "@/agent/types";
import { api } from "@/lib/api";
import type { Clip, Player } from "@/lib/types";
import type { SpeechConfig } from "./config";
import { deepgramProvider } from "./deepgram-provider";
import type { SpeechHandlers, SpeechProvider, SpeechProviderId, SpeechSession } from "./provider";
import { createWhisperProvider } from "./whisper/provider";

export type VoiceStatus = "idle" | "connecting" | "loading" | "listening";

export interface TurnResult {
  events: AgentEvent[];
  clips: Clip[];
}

interface Options {
  filmId: string;
  roster: Player[];
  speech: SpeechConfig;
  getVideoTime: () => number;
  onTurn: (result: TurnResult) => void;
}

const STORAGE_KEY = "film-room:speech-provider";

function readStoredProvider(): SpeechProviderId | null {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value === "whisper" || value === "deepgram" ? value : null;
  } catch {
    return null;
  }
}

// The stored choice lives in localStorage, so it is read as an external store: null on the server, the real value after hydration.
const choiceListeners = new Set<() => void>();
function subscribeToChoice(listener: () => void) {
  choiceListeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    choiceListeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}
let sessionChoice: SpeechProviderId | null = null;
function storeChoice(id: SpeechProviderId) {
  sessionChoice = id;
  try {
    localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // Private mode: the choice just lasts until the page is closed.
  }
  choiceListeners.forEach((listener) => listener());
}
const readChoice = () => readStoredProvider() ?? sessionChoice;
const noSubscription = () => () => {};

/**
 * Listens through the chosen speech provider and hands each burst of speech, with word
 * times placed on the video clock, to the server-side agent.
 */
export function useVoiceAgent({ filmId, roster, speech, getVideoTime, onTurn }: Options) {
  const [status, setStatus] = useState<VoiceStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [interim, setInterim] = useState("");
  const [loadPercent, setLoadPercent] = useState<number | null>(null);
  const [processing, setProcessing] = useState(0);
  const [heard, setHeard] = useState<string[]>([]);

  const optionsRef = useRef({ filmId, roster, getVideoTime, onTurn });
  useEffect(() => {
    optionsRef.current = { filmId, roster, getVideoTime, onTurn };
  });

  const stored = useSyncExternalStore(subscribeToChoice, readChoice, () => null);
  const providerId: SpeechProviderId = stored && (stored === "whisper" || speech.deepgramAvailable) ? stored : speech.defaultProvider;
  const provider: SpeechProvider = useMemo(
    () => (providerId === "deepgram" ? deepgramProvider : createWhisperProvider(speech.whisperModel)),
    [providerId, speech.whisperModel],
  );
  // Browser support is only known on the client.
  const unsupported = useSyncExternalStore(noSubscription, () => provider.unsupportedReason(), () => null);

  const session = useRef<{ speech: SpeechSession; stream: MediaStream; buffer: TimedWord[] } | null>(null);
  const attempt = useRef<AbortController | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());

  /** Turns run one at a time so the agent sees speech, and commands like "undo", in order. */
  const submit = useCallback((words: TimedWord[]) => {
    if (words.length === 0) return;
    setHeard((h) => [...h.slice(-4), words.map((w) => w.text).join(" ")]);
    for (const turn of splitTurns(words)) {
      setProcessing((n) => n + 1);
      queue.current = queue.current
        .then(async () => {
          const result = await api<TurnResult>("/api/agent/turn", {
            body: { filmId: optionsRef.current.filmId, words: turn },
          });
          optionsRef.current.onTurn(result);
        })
        .catch((e: unknown) => setError(e instanceof Error ? e.message : "The agent could not process that"))
        .finally(() => setProcessing((n) => n - 1));
    }
  }, []);

  /** Ends listening, then submits whatever the provider still delivers while it winds down. */
  const stop = useCallback(() => {
    attempt.current?.abort();
    attempt.current = null;
    const s = session.current;
    session.current = null;
    setInterim("");
    setLoadPercent(null);
    setStatus("idle");
    if (!s) return;
    s.stream.getTracks().forEach((t) => t.stop());
    void s.speech.stop().then(() => submit(s.buffer.splice(0)));
  }, [submit]);

  const start = useCallback(async () => {
    if (session.current || attempt.current) return;
    const reason = provider.unsupportedReason();
    if (reason) {
      setError(reason);
      return;
    }
    setError(null);
    setStatus("connecting");
    const controller = new AbortController();
    attempt.current = controller;
    let stream: MediaStream | undefined;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("This browser cannot use the microphone. Type your note instead.");
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");

      const buffer: TimedWord[] = [];
      const flush = () => submit(buffer.splice(0));
      const handlers: SpeechHandlers = {
        onLoading: (percent) => {
          setStatus("loading");
          setLoadPercent(percent);
        },
        onListening: () => {
          setLoadPercent(null);
          setStatus("listening");
        },
        onWords: (words) => buffer.push(...words),
        onInterim: setInterim,
        onUtteranceEnd: flush,
        onError: setError,
        onEnded: () => {
          if (session.current?.buffer === buffer) stop();
        },
      };
      const speechSession = await provider.start({
        stream,
        keyterms: optionsRef.current.roster.map((p) => p.name),
        getVideoTime: () => optionsRef.current.getVideoTime(),
        handlers,
        signal: controller.signal,
      });
      session.current = { speech: speechSession, stream, buffer };
      attempt.current = null;
    } catch (e) {
      stream?.getTracks().forEach((t) => t.stop());
      if (attempt.current === controller) {
        attempt.current = null;
        setStatus("idle");
        setLoadPercent(null);
      }
      if (controller.signal.aborted) return;
      setError(
        e instanceof DOMException && e.name === "NotAllowedError"
          ? "Microphone access was blocked. Allow it in your browser settings."
          : e instanceof Error
            ? e.message
            : "Could not start the microphone",
      );
    }
  }, [provider, stop, submit]);

  /** Same pipeline without a microphone: typed notes are placed at the current video time. */
  const sendText = useCallback(
    (text: string) => {
      const t = optionsRef.current.getVideoTime();
      submit(text.split(/\s+/).filter(Boolean).map((w) => ({ text: w, start: t, end: t })));
    },
    [submit],
  );

  useEffect(() => stop, [stop]);

  return {
    status,
    error,
    interim,
    loadPercent,
    processing,
    heard,
    provider: providerId,
    selectProvider: storeChoice,
    unsupported,
    start,
    stop,
    sendText,
    clearError: () => setError(null),
  };
}
