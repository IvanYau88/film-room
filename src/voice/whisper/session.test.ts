import { describe, expect, it, vi } from "vitest";
import type { TimedWord } from "@/agent/types";
import { RollingChunker, WHISPER_SAMPLE_RATE as RATE, type ChunkWord } from "./chunker";
import { WhisperSession, type WhisperEngine } from "./session";

const tone = (sec: number, level = 0.3) => new Float32Array(Math.round(sec * RATE)).fill(level);

function setup(transcripts: ChunkWord[][]) {
  let videoTime = 100;
  const transcribe = vi.fn<WhisperEngine["transcribe"]>();
  for (const t of transcripts) transcribe.mockResolvedValueOnce(t);
  transcribe.mockResolvedValue([]);
  const engine: WhisperEngine = { load: async () => {}, transcribe, dispose: () => {} };
  const words: TimedWord[] = [];
  const events: string[] = [];
  const handlers = {
    onWords: (w: TimedWord[]) => {
      words.push(...w);
      events.push(`words:${w.map((x) => x.text).join(" ")}`);
    },
    onInterim: (t: string) => t && events.push(`interim:${t}`),
    onUtteranceEnd: () => events.push("end"),
    onError: vi.fn(),
  };
  const session = new WhisperSession({ engine, getVideoTime: () => videoTime, handlers, chunker: new RollingChunker({ chunkSec: 4, searchSec: 0 }) });
  /** Feeds `sec` of speech in 0.25 s frames while the video plays at `rate`. */
  const speak = (sec: number, rate = 1, level = 0.3) => {
    for (let i = 0; i < sec * 4; i++) {
      videoTime += 0.25 * rate;
      session.pushPcm(tone(0.25, level));
    }
  };
  return { session, speak, words, events, transcribe, handlers, seek: (t: number) => (videoTime = t) };
}

describe("WhisperSession", () => {
  it("stamps each word with the video time at which it was spoken", async () => {
    const { session, speak, words } = setup([[{ text: "Josh", start: 1, end: 1.5 }, { text: "cut", start: 1.5, end: 2 }]]);
    speak(4.5);
    await session.finish();
    // The video played at 1x from 100 while the first chunk was recorded: audio 1 s is video 101.
    expect(words.map((w) => w.text)).toEqual(["Josh", "cut"]);
    expect(words[0]).toMatchObject({ start: expect.closeTo(101, 1), end: expect.closeTo(101.5, 1) });
    expect(words[1]!.start).toBeCloseTo(101.5, 1);
  });

  it("offsets words in later chunks by where the chunk starts, and follows pauses and seeks", async () => {
    const { session, speak, words, seek } = setup([
      [{ text: "first", start: 0.5, end: 1 }],
      // Second chunk: audio 4-8 s. The video is paused for the first half, then the reviewer seeks back to 30 s.
      [{ text: "paused", start: 0.5, end: 1 }, { text: "after", start: 3.5, end: 3.9 }],
    ]);
    speak(4); // first chunk: video plays from 100 to 104
    speak(2, 0); // paused at 104
    seek(30);
    speak(2.5, 1);
    await session.finish();
    const byText = Object.fromEntries(words.map((w) => [w.text, w]));
    expect(byText.first!.start).toBeCloseTo(100.5, 1);
    // Audio 4.5 s is inside the paused stretch: the video time holds still.
    expect(byText.paused!.start).toBeCloseTo(104, 1);
    // Audio 7.5 s is 1.25 s into playback after the seek to 30 s.
    expect(byText.after!.start).toBeCloseTo(31.5, 1);
  });

  it("never sends silence to the model and closes the turn when the speaker pauses", async () => {
    const { session, speak, events, transcribe } = setup([[{ text: "Nice", start: 0.2, end: 0.5 }]]);
    speak(3, 1);
    speak(5, 1, 0); // the speaker goes quiet for two chunks' worth
    await session.finish();
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(events).toEqual(["words:Nice", "interim:Nice", "end", "end", "end"]);
  });

  it("delivers words and ends the turn when listening stops mid-chunk", async () => {
    const { session, speak, events, words } = setup([[{ text: "undo", start: 0, end: 0.5 }]]);
    speak(1.5);
    expect(events).toEqual([]);
    await session.finish();
    expect(words.map((w) => w.text)).toEqual(["undo"]);
    expect(events.at(-1)).toBe("end");
  });

  it("ignores Whisper's non-speech markers", async () => {
    const { session, speak, events, words } = setup([[{ text: " [BLANK_AUDIO]", start: 0, end: 4 }]]);
    speak(4.5);
    await session.finish();
    expect(words).toEqual([]);
    // The marker chunk, the short tail and finishing each close the turn.
    expect(events).toEqual(["end", "end", "end"]);
  });

  it("reports an engine failure and keeps going", async () => {
    const { session, speak, handlers, transcribe, words } = setup([]);
    transcribe.mockRejectedValueOnce(new Error("model crashed")).mockResolvedValueOnce([{ text: "later", start: 0, end: 1 }]);
    speak(9);
    await session.finish();
    expect(handlers.onError).toHaveBeenCalledWith("model crashed");
    expect(words.map((w) => w.text)).toEqual(["later"]);
  });
});
