import type { TimedWord } from "@/agent/types";

export type SpeechProviderId = "whisper" | "deepgram";

/**
 * What a speech provider tells the voice hook. Words are always final and
 * already placed on the video clock, so the hook and the agent never see
 * provider-specific timing.
 */
export interface SpeechHandlers {
  /** The provider is downloading or initialising a model; `percent` is null when unknown. */
  onLoading(percent: number | null): void;
  /** The provider is ready and hearing the microphone. */
  onListening(): void;
  onWords(words: TimedWord[]): void;
  /** Provisional text for live display, "" to clear it. */
  onInterim(text: string): void;
  /** A pause in speech: the words so far form one turn for the agent. */
  onUtteranceEnd(): void;
  onError(message: string): void;
  /** The provider ended the session by itself (for example a dropped connection). */
  onEnded(): void;
}

export interface SpeechStartOptions {
  stream: MediaStream;
  /** Roster names, for providers that can bias recognition towards them. */
  keyterms: readonly string[];
  getVideoTime: () => number;
  handlers: SpeechHandlers;
  signal: AbortSignal;
}

export interface SpeechSession {
  /** Stops listening. Resolves once any audio still being transcribed has been delivered. */
  stop(): Promise<void>;
}

export interface SpeechProvider {
  id: SpeechProviderId;
  label: string;
  /** Why this browser cannot use the provider, or null when it can. */
  unsupportedReason(): string | null;
  start(options: SpeechStartOptions): Promise<SpeechSession>;
}
