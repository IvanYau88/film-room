import type { TimedWord } from "@/agent/types";
import { VideoClockLog } from "@/lib/video-clock";
import type { SpeechHandlers } from "../provider";
import { dropNonSpeech, RollingChunker, WHISPER_SAMPLE_RATE, type ChunkWord, type PcmChunk } from "./chunker";

/** The Whisper model, wherever it runs (a Web Worker in the app, a fake in tests). */
export interface WhisperEngine {
  /** Download and initialise the model; resolves when it can transcribe. Reports 0-100. */
  load(onProgress: (percent: number | null) => void): Promise<void>;
  /** Transcribe 16 kHz mono audio. Word times are seconds from the start of `samples`. */
  transcribe(samples: Float32Array): Promise<ChunkWord[]>;
  dispose(): void;
}

interface Options {
  engine: WhisperEngine;
  getVideoTime: () => number;
  handlers: Pick<SpeechHandlers, "onWords" | "onInterim" | "onUtteranceEnd" | "onError">;
  chunker?: RollingChunker;
}

/** Audio-clock samples are taken at most this often, as in the Deepgram path. */
const CLOCK_SAMPLE_SEC = 0.25;
/** Keep a minute of clock history: transcription can lag the microphone by a few chunks. */
const CLOCK_HISTORY_SEC = 60;
/** Audio shorter than this at the end of a session is not worth transcribing. */
const MIN_FINAL_CHUNK_SEC = 0.4;
const MAX_BACKLOG = 4;

/**
 * Turns microphone audio into words on the video clock.
 *
 * The audio clock is the count of samples received, and the player's
 * `currentTime` is sampled against it as audio arrives. Each chunk is
 * transcribed in order; its word times are offset by the chunk's start on the
 * audio clock and mapped through the same `VideoClockLog` the Deepgram path uses,
 * so pausing, rewinding and seeking while talking do not break timestamps.
 */
export class WhisperSession {
  private readonly clock = new VideoClockLog();
  private readonly chunker: RollingChunker;
  private lastClockSample = -Infinity;
  private queue: Promise<void> = Promise.resolve();
  private backlog = 0;
  private warnedSlow = false;
  private heard = "";

  constructor(private readonly options: Options) {
    this.chunker = options.chunker ?? new RollingChunker();
    this.sampleClock();
  }

  /** Feed 16 kHz mono audio, in the order it was recorded. */
  pushPcm(samples: Float32Array): void {
    const chunks = this.chunker.push(samples);
    this.sampleClock();
    for (const chunk of chunks) this.enqueue(chunk);
  }

  /** Transcribe what is left and resolve once every pending chunk has been delivered. */
  async finish(): Promise<void> {
    const rest = this.chunker.flush();
    if (rest && rest.samples.length / WHISPER_SAMPLE_RATE >= MIN_FINAL_CHUNK_SEC) this.enqueue(rest);
    await this.queue;
    this.endUtterance();
  }

  private sampleClock(): void {
    const at = this.chunker.elapsedSec;
    if (at - this.lastClockSample < CLOCK_SAMPLE_SEC) return;
    this.lastClockSample = at;
    this.clock.add(at, this.options.getVideoTime());
    this.clock.prune(at - CLOCK_HISTORY_SEC);
  }

  private enqueue(chunk: PcmChunk): void {
    this.backlog++;
    if (this.backlog > MAX_BACKLOG && !this.warnedSlow) {
      this.warnedSlow = true;
      this.options.handlers.onError("Speech recognition is running slower than you talk on this device. Pause between comments so it can catch up, or type your notes.");
    }
    this.queue = this.queue
      .then(() => this.process(chunk))
      .catch((e: unknown) => this.options.handlers.onError(e instanceof Error ? e.message : "Speech recognition failed"))
      .finally(() => this.backlog--);
  }

  private async process(chunk: PcmChunk): Promise<void> {
    const { handlers, engine } = this.options;
    // Silence is never sent to the model: Whisper invents words for it.
    const words = chunk.speech ? dropNonSpeech(await engine.transcribe(chunk.samples)) : [];
    if (words.length > 0) {
      const timed: TimedWord[] = words.map((w) => ({
        text: w.text.trim(),
        start: this.clock.videoTimeAt(chunk.startSec + w.start),
        end: this.clock.videoTimeAt(chunk.startSec + w.end),
      }));
      this.heard = [this.heard, ...timed.map((w) => w.text)].filter(Boolean).join(" ");
      handlers.onWords(timed);
      handlers.onInterim(this.heard);
    }
    if (words.length === 0 || chunk.endsInSilence) this.endUtterance();
  }

  private endUtterance(): void {
    this.heard = "";
    this.options.handlers.onInterim("");
    this.options.handlers.onUtteranceEnd();
  }
}
