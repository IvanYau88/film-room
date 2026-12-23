import { describe, expect, it } from "vitest";
import { DRAFT_LEAD_SECONDS, EXTEND_SECONDS } from "@/lib/clip-range";
import { runAgentTurn, resolveMentions } from "./graph";
import { MemoryClipStore, fakeLlm, words } from "./testing";
import type { AgentInput } from "./types";

const NAMES = ["Joel", "Rory", "Otis", "Remy", "Selene"];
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
      { llm: llmFor({ mentions: ["Rory"] }), clips: store },
      input("Rory was late on the swing to the break side"),
    );

    expect(events.map((e) => e.type)).toEqual(["drafted"]);
    const [clip] = store.clips;
    expect(clip).toBeDefined();
    expect(clip!.startSec).toBe(100 - DRAFT_LEAD_SECONDS);
    expect(clip!.endSec).toBeCloseTo(109.9);
    expect(clip!.playerIds).toEqual(["rory"]);
    expect(clip!.draft).toMatchObject({ tag: "negative", note: "Late swing to the break side." });
    expect(clip!.draft!.transcript).toContain("Rory was late");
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
    const events = await runAgentTurn({ llm, clips: store }, input("Otis made a really smart cut there"));
    expect(events.filter((e) => e.type === "notice")).toHaveLength(2);
    expect(store.clips[0]!.draft).toMatchObject({ tag: "coaching", note: "Otis made a really smart cut there" });
    expect(store.clips[0]!.playerIds).toEqual(["otis"]);
  });

  it("finds roster names spoken verbatim even when the segmenter missed them", async () => {
    const store = new MemoryClipStore();
    await runAgentTurn({ llm: llmFor({ mentions: [] }), clips: store }, input("Joel and Otis both ran the same lane"));
    expect(store.clips[0]!.playerIds.sort()).toEqual(["joel", "otis"]);
  });

  it("does not guess unknown names: they are surfaced on the clip", async () => {
    const store = new MemoryClipStore();
    await runAgentTurn({ llm: llmFor({ mentions: ["Dave"] }), clips: store }, input("Dave kept stalling at the cup"));
    expect(store.clips[0]!.playerIds).toEqual([]);
    expect(store.clips[0]!.unresolved).toEqual([{ mention: "Dave", reason: "unknown", candidateIds: [] }]);
  });

  it("does not guess between equally close names", async () => {
    const ambiguousRoster = [
      { id: "joel", name: "Joel" },
      { id: "joey", name: "Joey" },
    ];
    const store = new MemoryClipStore();
    await runAgentTurn(
      { llm: llmFor({ mentions: ["Joe"] }), clips: store },
      { ...input("Joe was open on the break the whole time"), roster: ambiguousRoster },
    );
    const clip = store.clips[0]!;
    expect(clip.playerIds).toEqual([]);
    expect(clip.unresolved[0]).toMatchObject({ mention: "Joe", reason: "ambiguous" });
    expect(clip.unresolved[0]!.candidateIds.sort()).toEqual(["joel", "joey"]);
  });

  it("offers a close name for the reviewer to confirm, never applies it", () => {
    const result = resolveMentions(["Selin"], "Selin got open", roster);
    expect(result.playerIds).toEqual([]);
    expect(result.fuzzy).toEqual([{ heard: "Selin", playerId: "selene" }]);
    expect(result.unresolved).toEqual([{ mention: "Selin", reason: "near", candidateIds: ["selene"] }]);
  });

  it("does not put a name that is not on the roster on the nearest player", () => {
    // "Tory" is one letter from Rory, but may well be someone else.
    const result = resolveMentions(["Tory"], "Tory cut deep", roster);
    expect(result.playerIds).toEqual([]);
    expect(result.unresolved).toEqual([{ mention: "Tory", reason: "near", candidateIds: ["rory"] }]);
  });

  it("asks which player when two on the roster share the name spoken", async () => {
    // Our Otis and the other team's, both offered on a game against them.
    const shared = [...roster, { id: "otis-them", name: "Otis" }];
    for (const mentions of [["Otis"], []]) {
      const store = new MemoryClipStore();
      await runAgentTurn({ llm: llmFor({ mentions }), clips: store }, { ...input("Otis was wide open on the break side"), roster: shared });
      expect(store.clips[0]!.playerIds).toEqual([]);
      expect(store.clips[0]!.unresolved).toEqual([{ mention: "Otis", reason: "ambiguous", candidateIds: ["otis", "otis-them"] }]);
    }
  });

  it("tags only the player named when ordinary words side by side spell another name", async () => {
    const names = ["Asa", "Isa", "Joel", "Joel Smith"].map((name) => ({ id: name, name }));
    for (const text of ["Joel is a step late on the swing", "Joel should clear as a handler there"]) {
      const store = new MemoryClipStore();
      await runAgentTurn({ llm: llmFor({ mentions: ["Joel"] }), clips: store }, { ...input(text), roster: names });
      expect(store.clips[0]).toMatchObject({ playerIds: ["Joel"], unresolved: [] });
    }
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
      store.seed("film1", { id: "c", startSec: 20, endSec: 30, playerIds: ["joel"], pending: false });
      await runAgentTurn({ llm: llmFor(), clips: store }, input("Make that clip longer."));
      await runAgentTurn({ llm: llmFor(), clips: store }, input("Mark that for Rory."));
      expect(store.clips[0]).toMatchObject({ startSec: 20, endSec: 30, playerIds: ["joel"] });
    });

    it("make that clip longer extends the latest clip within the film", async () => {
      const store = new MemoryClipStore();
      store.seed("film1", { id: "c", startSec: 20, endSec: 30 });
      await runAgentTurn({ llm: llmFor(), clips: store }, input("Make that clip longer."));
      expect(store.clips[0]).toMatchObject({ startSec: 17, endSec: 33 });
    });

    it("mark that for <name> adds the player and surfaces unknown names", async () => {
      const store = new MemoryClipStore();
      store.seed("film1", { id: "c", playerIds: ["joel"] });
      await runAgentTurn({ llm: llmFor(), clips: store }, input("Mark that for Rory and Dave."));
      expect(store.clips[0]!.playerIds.sort()).toEqual(["joel", "rory"]);
      expect(store.clips[0]!.unresolved).toEqual([{ mention: "Dave", reason: "unknown", candidateIds: [] }]);
    });

    it("applies a command and still drafts the comment spoken alongside it", async () => {
      const store = new MemoryClipStore();
      store.seed("film1", { id: "c", startSec: 20, endSec: 30 });
      const events = await runAgentTurn(
        { llm: llmFor({ tag: "positive" }), clips: store },
        input("Make that clip longer. Otis made a great cut there."),
      );
      expect(events.map((e) => e.type)).toEqual(["extended", "drafted"]);
      expect(store.clips).toHaveLength(2);
    });

    it("undo right after a comment removes the clip just described, not the one before it", async () => {
      const store = new MemoryClipStore();
      store.seed("film1", { id: "earlier", voice: true });
      const events = await runAgentTurn({ llm: llmFor(), clips: store }, input("Otis made a great cut there. Undo that."));
      expect(events.map((e) => e.type)).toEqual(["drafted", "undone"]);
      expect(store.clips.map((c) => c.id)).toEqual(["earlier"]);
    });

    it("longer and mark right after a comment change the clip just described, not the one before it", async () => {
      const store = new MemoryClipStore();
      store.seed("film1", { id: "earlier", startSec: 20, endSec: 30, voice: true });
      await runAgentTurn(
        { llm: llmFor(), clips: store },
        input("Great cut to the break side there. Mark that for Otis. Make that clip longer. Rory was late on the swing."),
      );
      const [earlier, cut, swing] = store.clips;
      expect(earlier).toMatchObject({ startSec: 20, endSec: 30, playerIds: [] });
      expect(cut!.playerIds).toEqual(["otis"]);
      expect(cut!.startSec).toBe(100 - DRAFT_LEAD_SECONDS - EXTEND_SECONDS);
      expect(swing!.playerIds).toEqual(["rory"]);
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
