import { describe, expect, it } from "vitest";
import { extractCommands, segmentChunk, splitSentences } from "./segment";
import { fakeLlm, words } from "./testing";

describe("splitSentences", () => {
  it("splits on sentence-ending punctuation and keeps a trailing fragment", () => {
    const ws = words("Nice cut. Late throw though! and then");
    expect(splitSentences(ws).map((s) => s.map((w) => w.text).join(" "))).toEqual([
      "Nice cut.",
      "Late throw though!",
      "and then",
    ]);
  });
});

describe("extractCommands", () => {
  it("separates commands from commentary and keeps order", () => {
    const ws = words("Josh made a great cut. Mark that for Ryan. Undo that. Ryan was late on the swing.");
    const { commands, chunks } = extractCommands(ws);
    expect(commands).toEqual([{ type: "mark", names: ["Ryan"] }, { type: "undo" }]);
    expect(chunks.map((c) => c.map((w) => w.text).join(" "))).toEqual([
      "Josh made a great cut.",
      "Ryan was late on the swing.",
    ]);
  });

  it("returns no chunks for a command-only utterance", () => {
    const { commands, chunks } = extractCommands(words("make that clip longer"));
    expect(commands).toEqual([{ type: "longer" }]);
    expect(chunks).toEqual([]);
  });
});

describe("segmentChunk", () => {
  const chunk = words("Josh cut deep early then Ryan threw it late and Owen bailed him out", 100);

  it("builds segments from word ranges and takes times from the transcript", async () => {
    const llm = fakeLlm({
      segmentation: () => ({
        thoughts: [
          { startWord: 0, endWord: 3, mentions: ["Josh"] },
          { startWord: 4, endWord: 12, mentions: ["Ryan", "Owen", "Ryan"] },
        ],
      }),
    });
    const { segments, usedFallback } = await segmentChunk(llm, chunk);
    expect(usedFallback).toBe(false);
    expect(segments).toHaveLength(2);
    expect(segments[0]).toMatchObject({ text: "Josh cut deep early", start: 100, mentions: ["Josh"] });
    expect(segments[1]).toMatchObject({ start: 104, mentions: ["Ryan", "Owen"] });
    expect(segments[1]!.end).toBeCloseTo(112.9);
  });

  it("drops thoughts that are too short to be a play comment", async () => {
    const llm = fakeLlm({
      segmentation: () => ({
        thoughts: [
          { startWord: 0, endWord: 0, mentions: [] },
          { startWord: 1, endWord: 12, mentions: [] },
        ],
      }),
    });
    const { segments } = await segmentChunk(llm, chunk);
    expect(segments).toHaveLength(1);
  });

  it.each([
    ["overlapping ranges", { thoughts: [{ startWord: 0, endWord: 5, mentions: [] }, { startWord: 4, endWord: 8, mentions: [] }] }],
    ["out of bounds", { thoughts: [{ startWord: 0, endWord: 99, mentions: [] }] }],
    ["reversed", { thoughts: [{ startWord: 6, endWord: 2, mentions: [] }] }],
  ])("falls back to one thought on %s", async (_, answer) => {
    const { segments, usedFallback } = await segmentChunk(fakeLlm({ segmentation: () => answer }), chunk);
    expect(usedFallback).toBe(true);
    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({ start: 100, text: chunk.map((w) => w.text).join(" ") });
  });

  it("falls back when the LLM call fails", async () => {
    const llm = fakeLlm({
      segmentation: () => {
        throw new Error("boom");
      },
    });
    const { usedFallback } = await segmentChunk(llm, chunk);
    expect(usedFallback).toBe(true);
  });
});
