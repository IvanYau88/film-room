import type { SpeechProviderId } from "./provider";

export interface SpeechConfig {
  /** Provider used until the reviewer picks another one in the voice panel. */
  defaultProvider: SpeechProviderId;
  /** Whether the Deepgram alternative is offered; needs `DEEPGRAM_API_KEY` on the server. */
  deepgramAvailable: boolean;
  /** Hugging Face model id the in-browser Whisper provider loads. */
  whisperModel: string;
}

export const DEFAULT_WHISPER_MODEL = "Xenova/whisper-base.en";

/**
 * Speech settings from the server environment. In-browser Whisper is the default;
 * Deepgram is opt-in: it needs a key, and `SPEECH_PROVIDER=deepgram` to be the default.
 */
export function resolveSpeechConfig(env: Record<string, string | undefined>): SpeechConfig {
  const deepgramAvailable = Boolean(env.DEEPGRAM_API_KEY?.trim());
  const wantsDeepgram = env.SPEECH_PROVIDER?.trim().toLowerCase() === "deepgram";
  return {
    defaultProvider: wantsDeepgram && deepgramAvailable ? "deepgram" : "whisper",
    deepgramAvailable,
    whisperModel: env.WHISPER_MODEL?.trim() || DEFAULT_WHISPER_MODEL,
  };
}
