import { describe, expect, it } from "vitest";
import { dropNonSpeech, Resampler, RollingChunker, spreadWords, WHISPER_SAMPLE_RATE as RATE } from "./chunker";

const tone = (sec: number, level = 0.3) => new Float32Array(Math.round(sec * RATE)).fill(level);
const quiet = (sec: number) => tone(sec, 0);
const concat = (...parts: Float32Array[]) => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

describe("RollingChunker", () => {
  it("emits back-to-back chunks of a few seconds, each stamped with its start on the audio clock", () => {
    const chunker = new RollingChunker({ chunkSec: 4 });
    const chunks = chunker.push(concat(tone(3.5), quiet(0.2), tone(3.5), quiet(0.2), tone(2)));
    expect(chunks).toHaveLength(2);
    expect(chunks[0]!.startSec).toBe(0);
    expect(chunks[1]!.startSec).toBeCloseTo(chunks[0]!.samples.length / RATE);
    for (const c of chunks) {
      expect(c.samples.length / RATE).toBeGreaterThanOrEqual(3);
      expect(c.samples.length / RATE).toBeLessThanOrEqual(4.5);
    }
    expect(chunker.elapsedSec).toBeCloseTo(9.4);
  });

  it("loses no audio: chunks plus the flushed remainder are the whole stream, in order", () => {
    const chunker = new RollingChunker({ chunkSec: 2 });
    const input = Float32Array.from({ length: RATE * 5 + 123 }, (_, i) => Math.sin(i / 50) * 0.4);
    const out = [...chunker.push(input.slice(0, 10_000)), ...chunker.push(input.slice(10_000)), chunker.flush()!];
    expect(chunker.flush()).toBeNull();
    const joined = concat(...out.map((c) => c.samples));
    expect(joined).toEqual(input);
    let at = 0;
    for (const c of out) {
      expect(c.startSec).toBeCloseTo(at / RATE, 6);
      at += c.samples.length;
    }
  });

  it("cuts at the quietest moment near the end of a chunk, so a word is not split", () => {
    const chunker = new RollingChunker({ chunkSec: 4, searchSec: 1 });
    // Speech, a 100 ms gap at 3.4 s, then more speech.
    const [first] = chunker.push(concat(tone(3.4), quiet(0.1), tone(2)));
    expect(first!.samples.length / RATE).toBeGreaterThanOrEqual(3.4);
    expect(first!.samples.length / RATE).toBeLessThanOrEqual(3.55);
  });

  it("waits for a gap in continuous speech, up to the maximum, rather than splitting a word", () => {
    const chunker = new RollingChunker({ chunkSec: 4, maxChunkSec: 8 });
    expect(chunker.push(tone(7))).toHaveLength(0);
    const [chunk] = chunker.push(concat(tone(0.5), quiet(0.2)));
    expect(chunk!.samples.length / RATE).toBeCloseTo(7.55, 1);
    // No gap at all: cut at the maximum.
    const steady = new RollingChunker({ chunkSec: 4, maxChunkSec: 8 });
    expect(steady.push(tone(8.5))).toHaveLength(1);
  });

  it("flags silent chunks and chunks that end in a pause", () => {
    const chunker = new RollingChunker({ chunkSec: 4, searchSec: 0, pauseSec: 0.8 });
    const [talking, paused, silent] = chunker.push(concat(tone(4), concat(tone(1.5), quiet(2.5)), quiet(4)));
    expect(talking).toMatchObject({ speech: true, endsInSilence: false });
    expect(paused).toMatchObject({ speech: true, endsInSilence: true });
    expect(silent).toMatchObject({ speech: false, endsInSilence: true });
  });
});

describe("Resampler", () => {
  it("downsamples 48 kHz to 16 kHz by averaging", () => {
    const out = new Resampler(48_000).push(Float32Array.from([0, 3, 6, 9, 12, 15]));
    expect(Array.from(out)).toEqual([3, 12]);
  });

  it("gives the same samples however the input is split into frames", () => {
    const input = Float32Array.from({ length: 4410 }, (_, i) => Math.sin(i / 20));
    const whole = new Resampler(44_100).push(input);
    const r = new Resampler(44_100);
    const parts = [r.push(input.slice(0, 1000)), r.push(input.slice(1000, 1013)), r.push(input.slice(1013))];
    const split = concat(...parts);
    expect(split.length).toBe(whole.length);
    split.forEach((v, i) => expect(v).toBeCloseTo(whole[i]!, 5));
    expect(whole.length).toBeCloseTo((4410 * 16_000) / 44_100, 0);
  });

  it("passes 16 kHz audio through untouched", () => {
    const input = Float32Array.from([1, 2, 3]);
    expect(new Resampler(16_000).push(input)).toBe(input);
  });
});

describe("words", () => {
  it("drops Whisper's non-speech markers", () => {
    const words = [
      { text: " [BLANK_AUDIO]", start: 0, end: 1 },
      { text: " (music)", start: 1, end: 2 },
      { text: " ♪", start: 2, end: 3 },
      { text: " Joel", start: 3, end: 3.4 },
    ];
    expect(dropNonSpeech(words).map((w) => w.text)).toEqual([" Joel"]);
  });

  it("spreads text evenly over the chunk when the model gives no word times", () => {
    expect(spreadWords("nice cut Joel", 3)).toEqual([
      { text: "nice", start: 0, end: 1 },
      { text: "cut", start: 1, end: 2 },
      { text: "Joel", start: 2, end: 3 },
    ]);
    expect(spreadWords("  ", 3)).toEqual([]);
  });
});
