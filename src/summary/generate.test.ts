import { describe, expect, it } from "vitest";
import { fakeLlm } from "@/agent/testing";
import type { ClipWithFilm, Player } from "@/lib/types";
import { clipsFingerprint } from "./fingerprint";
import { generatePlayerSummary, summaryPrompt } from "./generate";

const player: Player = { id: "p1", slug: "josh", name: "Josh" };
const film = { id: "f1", title: "Regionals pool play", youtubeId: "dQw4w9WgXcQ", filmedOn: "2026-09-12", durationSec: 3000 };

function clip(id: string, tag: ClipWithFilm["tag"], note: string, startSec = 10, coachNote = ""): ClipWithFilm {
  return {
    id, filmId: "f1", startSec, endSec: startSec + 8, tag, note, coachNote, status: "accepted", source: "manual",
    transcript: null, unresolved: [], playerIds: ["p1"], strokes: [], createdAt: "2026-09-13T00:00:00Z", updatedAt: "2026-09-13T00:00:00Z", film,
  };
}
const clips = [clip("a", "positive", "Great deep cut"), clip("b", "negative", "Late on the swing", 90), clip("c", "negative", "Stalled the cup again", 200)];

describe("generatePlayerSummary", () => {
  it("never gives the model coach notes, since players read the summary", () => {
    const prompt = summaryPrompt(player, [clip("a", "negative", "Late on the swing", 10, "Benched if this continues")]);
    expect(prompt).toContain("Late on the swing");
    expect(prompt).not.toContain("Benched");
  });

  it("maps cited clip numbers back to clip ids", async () => {
    const llm = fakeLlm({
      player_summary: () => ({
        strengths: [{ text: "Explosive deep cuts.", clips: [1] }],
        recurringIssues: [{ text: "Late and slow on resets.", clips: [2, 3] }],
        coachingPoints: [{ text: "Swing earlier.", clips: [2] }],
      }),
    });
    const summary = await generatePlayerSummary(llm, player, clips);
    expect(summary.strengths).toEqual([{ text: "Explosive deep cuts.", clipIds: ["a"] }]);
    expect(summary.recurringIssues[0]!.clipIds).toEqual(["b", "c"]);
  });

  it("drops invalid citations and points with no evidence left", async () => {
    const llm = fakeLlm({
      player_summary: () => ({
        strengths: [{ text: "Made-up praise.", clips: [42] }, { text: "Real praise.", clips: [1, 99, 1] }],
        recurringIssues: [{ text: "No citation at all.", clips: [] }],
        coachingPoints: [],
      }),
    });
    const summary = await generatePlayerSummary(llm, player, clips);
    expect(summary.strengths).toEqual([{ text: "Real praise.", clipIds: ["a"] }]);
    expect(summary.recurringIssues).toEqual([]);
  });

  it("refuses to summarise a player with no clips and never calls the LLM", async () => {
    const llm = fakeLlm({});
    await expect(generatePlayerSummary(llm, player, [])).rejects.toThrow(/no clips/i);
    expect(llm.calls).toEqual([]);
  });

  it("numbers clips with film, time, tag and note in the prompt", () => {
    const prompt = summaryPrompt(player, clips);
    expect(prompt).toContain('[2] film="Regionals pool play" (2026-09-12) at 1:30 - 1:38 tag=negative note="Late on the swing"');
  });
});

describe("clipsFingerprint", () => {
  it("is stable regardless of order", () => {
    expect(clipsFingerprint(clips)).toBe(clipsFingerprint([...clips].reverse()));
  });

  it("changes when a clip is added, removed, or edited", () => {
    const base = clipsFingerprint(clips);
    expect(clipsFingerprint(clips.slice(1))).not.toBe(base);
    expect(clipsFingerprint([...clips, clip("d", "positive", "x")])).not.toBe(base);
    expect(clipsFingerprint([{ ...clips[0]!, note: "Edited" }, ...clips.slice(1)])).not.toBe(base);
    expect(clipsFingerprint([{ ...clips[0]!, endSec: 99 }, ...clips.slice(1)])).not.toBe(base);
  });
});
