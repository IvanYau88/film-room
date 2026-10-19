/** Whisper models take mono audio at 16 kHz. */
export const WHISPER_SAMPLE_RATE = 16_000;

/**
 * Streaming downsampler: averages the source samples under each output sample,
 * and carries its position across calls so frame boundaries leave no seams.
 */
export class Resampler {
  private readonly ratio: number;
  private sum = 0;
  private weight = 0;

  constructor(
    fromRate: number,
    toRate: number = WHISPER_SAMPLE_RATE,
  ) {
    this.ratio = fromRate / toRate;
  }

  push(input: Float32Array): Float32Array {
    if (this.ratio === 1) return input;
    const out: number[] = [];
    for (const sample of input) {
      let left = 1;
      while (left > 1e-9) {
        const take = Math.min(this.ratio - this.weight, left);
        this.sum += sample * take;
        this.weight += take;
        left -= take;
        if (this.weight >= this.ratio - 1e-9) {
          out.push(this.sum / this.ratio);
          this.sum = 0;
          this.weight = 0;
        }
      }
    }
    return Float32Array.from(out);
  }
}

export interface PcmChunk {
  samples: Float32Array;
  /** Seconds from the start of the microphone stream to the first sample. */
  startSec: number;
  /** Whether anything in the chunk is louder than the silence threshold. */
  speech: boolean;
  /** Whether the chunk's last moments are quiet, so the speaker has probably paused. */
  endsInSilence: boolean;
}

export interface ChunkerOptions {
  /** Target chunk length in seconds. */
  chunkSec?: number;
  /** A chunk is cut at the quietest moment from this far before `chunkSec` onwards, to avoid splitting a word. 0 cuts at `chunkSec` exactly. */
  searchSec?: number;
  /** Continuous speech with no gap is cut here at the latest. */
  maxChunkSec?: number;
  /** RMS level below which a frame counts as silence. */
  silenceRms?: number;
  /** Quiet this long at the end of a chunk counts as a pause. */
  pauseSec?: number;
  sampleRate?: number;
}

const FRAME_SEC = 0.05;

const rms = (samples: Float32Array, from: number, to: number): number => {
  let sum = 0;
  for (let i = from; i < to; i++) sum += samples[i]! * samples[i]!;
  return to > from ? Math.sqrt(sum / (to - from)) : 0;
};

/**
 * Cuts a continuous 16 kHz stream into back-to-back chunks of a few seconds.
 * Once a chunk is long enough it is cut at the first real gap in the speech, so
 * words are rarely split across two chunks (continuous speech waits up to
 * `maxChunkSec`), and every chunk records where it starts on the audio clock.
 */
export class RollingChunker {
  private readonly rate: number;
  private readonly chunkSamples: number;
  private readonly searchSamples: number;
  private readonly maxSamples: number;
  private readonly gapRms: number;
  private readonly frame: number;
  private readonly silenceRms: number;
  private readonly pauseFrames: number;
  private pending: Float32Array = new Float32Array(0);
  private emitted = 0;
  private received = 0;

  constructor({
    chunkSec = 4,
    searchSec = 1,
    maxChunkSec = chunkSec * 2,
    silenceRms = 0.01,
    pauseSec = 0.8,
    sampleRate = WHISPER_SAMPLE_RATE,
  }: ChunkerOptions = {}) {
    this.rate = sampleRate;
    this.chunkSamples = Math.round(chunkSec * sampleRate);
    this.searchSamples = Math.min(Math.round(searchSec * sampleRate), this.chunkSamples);
    this.maxSamples = Math.max(Math.round(maxChunkSec * sampleRate), this.chunkSamples);
    // Quiet enough to be a gap between phrases, which is looser than the level that counts as silence.
    this.gapRms = silenceRms * 2;
    this.frame = Math.max(1, Math.round(FRAME_SEC * sampleRate));
    this.silenceRms = silenceRms;
    this.pauseFrames = Math.max(1, Math.round(pauseSec / FRAME_SEC));
  }

  /** Seconds of audio received so far: the audio clock "now". */
  get elapsedSec(): number {
    return this.received / this.rate;
  }

  push(samples: Float32Array): PcmChunk[] {
    this.received += samples.length;
    const merged = new Float32Array(this.pending.length + samples.length);
    merged.set(this.pending);
    merged.set(samples, this.pending.length);
    this.pending = merged;

    const chunks: PcmChunk[] = [];
    while (this.pending.length >= this.chunkSamples) {
      const at = this.cutPoint();
      if (at === null) break;
      chunks.push(this.cut(at));
    }
    return chunks;
  }

  /** The audio still waiting for a full chunk, e.g. when listening stops. Null when there is none. */
  flush(): PcmChunk | null {
    return this.pending.length > 0 ? this.cut(this.pending.length) : null;
  }

  /** Where to cut the pending audio, or null to wait for a gap in continuous speech. */
  private cutPoint(): number | null {
    if (this.searchSamples === 0) return this.chunkSamples;
    const forced = this.pending.length >= this.maxSamples;
    const end = Math.min(this.pending.length, this.maxSamples);
    let best = end;
    let bestLevel = Infinity;
    for (let at = this.chunkSamples - this.searchSamples; at + this.frame <= end; at += this.frame) {
      const level = rms(this.pending, at, at + this.frame);
      if (level < bestLevel) {
        bestLevel = level;
        best = at + this.frame;
      }
    }
    return bestLevel <= this.gapRms || forced ? best : null;
  }

  private cut(length: number): PcmChunk {
    const samples = this.pending.slice(0, length);
    this.pending = this.pending.slice(length);
    const chunk = { samples, startSec: this.emitted / this.rate, ...this.describe(samples) };
    this.emitted += length;
    return chunk;
  }

  private describe(samples: Float32Array): Pick<PcmChunk, "speech" | "endsInSilence"> {
    const frames = Math.ceil(samples.length / this.frame);
    const loud = (i: number) => rms(samples, i * this.frame, Math.min(samples.length, (i + 1) * this.frame)) >= this.silenceRms;
    let speech = false;
    let quietTail = 0;
    for (let i = 0; i < frames; i++) {
      if (loud(i)) {
        speech = true;
        quietTail = 0;
      } else quietTail++;
    }
    return { speech, endsInSilence: quietTail >= this.pauseFrames };
  }
}

export interface ChunkWord {
  text: string;
  /** Seconds from the start of the chunk. */
  start: number;
  end: number;
}

/** Whisper marks non-speech like "[BLANK_AUDIO]" or "(music)"; the agent should not hear those as words. */
const NON_SPEECH = /^[[(*♪].*[\])*♪]$|^[♪\s]+$/u;

export function dropNonSpeech(words: ChunkWord[]): ChunkWord[] {
  return words.filter((w) => {
    const text = w.text.trim();
    return text.length > 0 && !NON_SPEECH.test(text);
  });
}

/** For models that return text without word times: spread the words evenly over the chunk. */
export function spreadWords(text: string, durationSec: number): ChunkWord[] {
  const tokens = text.split(/\s+/).filter(Boolean);
  const step = durationSec / Math.max(tokens.length, 1);
  return tokens.map((token, i) => ({ text: token, start: i * step, end: (i + 1) * step }));
}
