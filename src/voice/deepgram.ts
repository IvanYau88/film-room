import type { TimedWord } from "@/agent/types";
import type { VideoClockLog } from "@/lib/video-clock";

/** A word as Deepgram reports it: seconds since the start of the audio stream. */
export interface AudioWord {
  text: string;
  start: number;
  end: number;
}

export type DeepgramEvent =
  | { type: "final"; words: AudioWord[] }
  | { type: "interim"; transcript: string }
  | { type: "utteranceEnd" }
  | { type: "ignore" };

interface RawWord {
  word?: string;
  punctuated_word?: string;
  start?: number;
  end?: number;
}

export function parseDeepgramMessage(raw: string): DeepgramEvent {
  let msg: Record<string, unknown>;
  try {
    msg = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return { type: "ignore" };
  }
  if (msg.type === "UtteranceEnd") return { type: "utteranceEnd" };
  if (msg.type !== "Results") return { type: "ignore" };

  const alt = (msg.channel as { alternatives?: Array<{ transcript?: string; words?: RawWord[] }> } | undefined)
    ?.alternatives?.[0];
  if (!alt) return { type: "ignore" };
  if (!msg.is_final) return alt.transcript ? { type: "interim", transcript: alt.transcript } : { type: "ignore" };

  const words = (alt.words ?? []).flatMap((w): AudioWord[] => {
    const text = w.punctuated_word ?? w.word;
    return text && typeof w.start === "number" && typeof w.end === "number"
      ? [{ text, start: w.start, end: w.end }]
      : [];
  });
  return words.length ? { type: "final", words } : { type: "ignore" };
}

export function buildDeepgramUrl(keyterms: readonly string[]): string {
  const params = new URLSearchParams({
    model: "nova-3",
    language: "en",
    punctuate: "true",
    smart_format: "true",
    interim_results: "true",
    utterance_end_ms: "1500",
  });
  // Boosts the roster names, which are otherwise easy to mishear.
  for (const term of keyterms) params.append("keyterm", term);
  return `wss://api.deepgram.com/v1/listen?${params.toString()}`;
}

/** Place audio-stream timestamps on the video clock. */
export function toVideoWords(words: AudioWord[], clock: VideoClockLog): TimedWord[] {
  return words.map((w) => ({ text: w.text, start: clock.videoTimeAt(w.start), end: clock.videoTimeAt(w.end) }));
}
