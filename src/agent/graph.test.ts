import { describe, expect, it } from "vitest";
import { DRAFT_LEAD_SECONDS } from "@/lib/clip-range";
import { runAgentTurn, resolveMentions } from "./graph";
import { MemoryClipStore, fakeLlm, words } from "./testing";
import type { AgentInput } from "./types";

const NAMES = ["Josh", "Ryan", "Owen", "Riley", "Sureyya"];
const roster = NAMES.map((name) => ({ id: name.toLowerCase(), name }));

const input = (text: string, start = 100): AgentInput => ({
  filmId: "film1",
  durationSec: 600,
  roster,
  words: words(text, start),
});

function llmFor(opts: { mentions?: string[]; tag?: "positive" | "negative" | "coaching" } = {}) {
  return fakeLlm({
    segmentation: (req) => {
      const count = String(req.prompt).split("\n").length - 1;
      return { thoughts: [{ startWord: 0, endWord: count - 1, mentions: opts.mentions ?? [] }] };
    },
    clip_draft: () => ({ tag: opts.tag ?? "negative", summary: "Late swing to the break side." }),
  });
}

describe("voice agent graph", () => {
  it("drafts a pending clip from a comment: backed-up start, segment end, tag and summary", async () => {
    const store = new MemoryClipStore();
    const events = await runAgentTurn(
      { llm: llmFor({ mentions: ["Ryan"] }), clips: store },
      input("Ryan was late on the swing to the break side"),
    );

    expect(events.map((e) => e.type)).toEqual(["drafted"]);
    const [clip] = store.clips;
    expect(clip).toBeDefined();
    expect(clip!.startSec).toBe(100 - DRAFT_LEAD_SECONDS);
    expect(clip!.endSec).toBeCloseTo(109.9);
    expect(clip!.playerIds).toEqual(["ryan"]);
    expect(clip!.draft).toMatchObject({ tag: "negative", note: "Late swing to the break side." });
    expect(clip!.draft!.transcript).toContain("Ryan was late");
  });

  it("is not blocked by a failing LLM: segmentation and drafting fall back and say so", async () => {
    const store = new MemoryClipStore();
    const llm = fakeLlm({
      segmentation: () => {
        throw new Error("down");
      },
      clip_draft: () => {
        throw new Error("down");
      },
    });
    const events = await runAgentTurn({ llm, clips: store }, input("Owen made a really smart cut there"));
    expect(events.filter((e) => e.type === "notice")).toHaveLength(2);
    expect(store.clips[0]!.draft).toMatchObject({ tag: "coaching", note: "Owen made a really smart cut there" });
    expect(store.clips[0]!.playerIds).toEqual(["owen"]);
  });

  it("finds roster names spoken verbatim even when the segmenter missed them", async () => {
    const store = new MemoryClipStore();
    await runAgentTurn({ llm: llmFor({ mentions: [] }), clips: store }, input("Josh and Owen both ran the same lane"));
    expect(store.clips[0]!.playerIds.sort()).toEqual(["josh", "owen"]);
  });

  it("does not guess unknown names: they are surfaced on the clip", async () => {
    const store = new MemoryClipStore();
    await runAgentTurn({ llm: llmFor({ mentions: ["Dave"] }), clips: store }, input("Dave kept stalling at the cup"));
    expect(store.clips[0]!.playerIds).toEqual([]);
    expect(store.clips[0]!.unresolved).toEqual([{ mention: "Dave", reason: "unknown", candidateIds: [] }]);
  });

  it("does not guess between equally close names", async () => {
    const ambiguousRoster = [
      { id: "josh", name: "Josh" },
      { id: "joss", name: "Joss" },
    ];
    const store = new MemoryClipStore();
    await runAgentTurn(
      { llm: llmFor({ mentions: ["Jos"] }), clips: store },
      { ...input("Jos was open on the break the whole time"), roster: ambiguousRoster },
    );
    const clip = store.clips[0]!;
    expect(clip.playerIds).toEqual([]);
    expect(clip.unresolved[0]).toMatchObject({ mention: "Jos", reason: "ambiguous" });
    expect(clip.unresolved[0]!.candidateIds.sort()).toEqual(["josh", "joss"]);
  });

  it("offers a close name for the reviewer to confirm, never applies it", () => {
    const result = resolveMentions(["Suraya"], "Suraya got open", roster);
    expect(result.playerIds).toEqual([]);
    expect(result.fuzzy).toEqual([{ heard: "Suraya", playerId: "sureyya" }]);
    expect(result.unresolved).toEqual([{ mention: "Suraya", reason: "near", candidateIds: ["sureyya"] }]);
  });

  it("does not put a name that is not on the roster on the nearest player", () => {
    // "Bryan" is one letter from Ryan, but may well be someone else.
    const result = resolveMentions(["Bryan"], "Bryan cut deep", roster);
    expect(result.playerIds).toEqual([]);
    expect(result.unresolved).toEqual([{ mention: "Bryan", reason: "near", candidateIds: ["ryan"] }]);
  });

  describe("voice commands", () => {
    it("undo removes the latest voice clip and calls no LLM", async () => {
      const store = new MemoryClipStore();
      store.seed("film1", { id: "manual", voice: false });
      store.seed("film1", { id: "voice1", voice: true });
      const llm = llmFor();
      const events = await runAgentTurn({ llm, clips: store }, input("Undo that."));
      expect(events).toEqual([{ type: "undone", clipId: "voice1" }]);
      expect(store.clips.map((c) => c.id)).toEqual(["manual"]);
      expect(llm.calls).toEqual([]);
    });

    it("undo with nothing to undo says so", async () => {
      const store = new MemoryClipStore();
      store.seed("film1", { id: "manual", voice: false });
      const events = await runAgentTurn({ llm: llmFor(), clips: store }, input("undo"));
      expect(events).toEqual([{ type: "notice", message: "Nothing to undo." }]);
      expect(store.clips).toHaveLength(1);
    });

    it("undo never deletes an accepted clip", async () => {
      const store = new MemoryClipStore();
      store.seed("film1", { id: "voice1", voice: true, pending: false });
      const events = await runAgentTurn({ llm: llmFor(), clips: store }, input("Undo that."));
      expect(events).toEqual([{ type: "notice", message: expect.stringContaining("already accepted") }]);
      expect(store.clips.map((c) => c.id)).toEqual(["voice1"]);
    });

    it("longer and mark leave an accepted clip alone", async () => {
      const store = new MemoryClipStore();
      store.seed("film1", { id: "c", startSec: 20, endSec: 30, playerIds: ["josh"], pending: false });
      await runAgentTurn({ llm: llmFor(), clips: store }, input("Make that clip longer."));
      await runAgentTurn({ llm: llmFor(), clips: store }, input("Mark that for Ryan."));
      expect(store.clips[0]).toMatchObject({ startSec: 20, endSec: 30, playerIds: ["josh"] });
    });

    it("make that clip longer extends the latest clip within the film", async () => {
      const store = new MemoryClipStore();
      store.seed("film1", { id: "c", startSec: 20, endSec: 30 });
      await runAgentTurn({ llm: llmFor(), clips: store }, input("Make that clip longer."));
      expect(store.clips[0]).toMatchObject({ startSec: 17, endSec: 33 });
    });

    it("mark that for <name> adds the player and surfaces unknown names", async () => {
      const store = new MemoryClipStore();
      store.seed("film1", { id: "c", playerIds: ["josh"] });
      await runAgentTurn({ llm: llmFor(), clips: store }, input("Mark that for Ryan and Dave."));
      expect(store.clips[0]!.playerIds.sort()).toEqual(["josh", "ryan"]);
      expect(store.clips[0]!.unresolved).toEqual([{ mention: "Dave", reason: "unknown", candidateIds: [] }]);
    });

    it("applies a command and still drafts the comment spoken alongside it", async () => {
      const store = new MemoryClipStore();
      store.seed("film1", { id: "c", startSec: 20, endSec: 30 });
      const events = await runAgentTurn(
        { llm: llmFor({ tag: "positive" }), clips: store },
        input("Make that clip longer. Owen made a great cut there."),
      );
      expect(events.map((e) => e.type)).toEqual(["extended", "drafted"]);
      expect(store.clips).toHaveLength(2);
    });

    it("tells the reviewer when a command has no clip to act on", async () => {
      const store = new MemoryClipStore();
      const events = await runAgentTurn({ llm: llmFor(), clips: store }, input("make that clip longer"));
      expect(events[0]).toMatchObject({ type: "notice" });
    });
  });

  it("ignores chatter too short to be a play comment", async () => {
    const store = new MemoryClipStore();
    const llm = llmFor();
    const events = await runAgentTurn({ llm, clips: store }, input("Okay nice."));
    expect(events).toEqual([expect.objectContaining({ type: "ignored" })]);
    expect(store.clips).toHaveLength(0);
    expect(llm.calls).toEqual([]);
  });
});
