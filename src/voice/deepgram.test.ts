import { describe, expect, it } from "vitest";
import { VideoClockLog } from "@/lib/video-clock";
import { buildDeepgramUrl, parseDeepgramMessage, toVideoWords } from "./deepgram";

const results = (isFinal: boolean, words: object[], transcript = "hi") =>
  JSON.stringify({ type: "Results", is_final: isFinal, channel: { alternatives: [{ transcript, words }] } });

describe("parseDeepgramMessage", () => {
  it("parses final results with punctuated words", () => {
    const event = parseDeepgramMessage(
      results(true, [
        { word: "josh", punctuated_word: "Josh", start: 1.2, end: 1.5 },
        { word: "cut", start: 1.5, end: 1.8 },
      ]),
    );
    expect(event).toEqual({
      type: "final",
      words: [
        { text: "Josh", start: 1.2, end: 1.5 },
        { text: "cut", start: 1.5, end: 1.8 },
      ],
    });
  });

  it("surfaces interim transcripts for live display", () => {
    expect(parseDeepgramMessage(results(false, [], "josh cu"))).toEqual({ type: "interim", transcript: "josh cu" });
  });

  it("recognises utterance end and ignores everything else", () => {
    expect(parseDeepgramMessage(JSON.stringify({ type: "UtteranceEnd", last_word_end: 3 }))).toEqual({ type: "utteranceEnd" });
    expect(parseDeepgramMessage(JSON.stringify({ type: "Metadata" }))).toEqual({ type: "ignore" });
    expect(parseDeepgramMessage("not json")).toEqual({ type: "ignore" });
    expect(parseDeepgramMessage(results(true, []))).toEqual({ type: "ignore" });
  });
});

describe("buildDeepgramUrl", () => {
  it("requests streaming results and boosts the roster names", () => {
    const url = new URL(buildDeepgramUrl(["Adusei", "Sureyya"]));
    expect(url.host).toBe("api.deepgram.com");
    expect(url.searchParams.get("interim_results")).toBe("true");
    expect(url.searchParams.getAll("keyterm")).toEqual(["Adusei", "Sureyya"]);
  });
});

describe("toVideoWords", () => {
  it("records the video time at each word, even when the video was paused or seeked", () => {
    const clock = new VideoClockLog();
    // Audio 0-2s: video plays from 100. Audio 2-4s: paused at 102. At audio 4s the reviewer seeks back to 60.
    for (const [a, v] of [[0, 100], [1, 101], [2, 102], [3, 102], [4, 102], [4.25, 60], [5, 61]] as const) clock.add(a, v);
    const words = toVideoWords(
      [
        { text: "nice", start: 0.5, end: 0.9 },
        { text: "cut", start: 3, end: 3.4 },
        { text: "again", start: 4.5, end: 4.8 },
      ],
      clock,
    );
    expect(words[0]!.start).toBeCloseTo(100.5);
    expect(words[1]).toMatchObject({ start: 102, end: 102 });
    expect(words[2]!.start).toBeCloseTo(60.33, 1);
  });
});
