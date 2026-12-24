// @vitest-environment happy-dom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TimedWord } from "@/agent/types";
import { useVoiceAgent } from "./use-voice-agent";

afterEach(() => vi.unstubAllGlobals());

/** The hook with a server that records the words of each turn. */
function setup() {
  const turns: string[][] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      turns.push((JSON.parse(String(init.body)) as { words: TimedWord[] }).words.map((w) => w.text));
      return Response.json({ events: [], clips: [] });
    }),
  );
  const { result } = renderHook(() =>
    useVoiceAgent({
      filmId: "f",
      roster: [],
      speech: { defaultProvider: "whisper", deepgramAvailable: false, whisperModel: "m" },
      getVideoTime: () => 12,
      onTurn: () => {},
    }),
  );
  return { turns, result };
}

describe("useVoiceAgent", () => {
  it("sends a long stretch of speech as several turns the server accepts, cut between sentences, losing no word", async () => {
    const { turns, result } = setup();
    const said = Array.from({ length: 1300 }, (_, i) => (i % 9 === 8 ? `w${i}.` : `w${i}`));
    act(() => result.current.sendText(said.join(" ")));
    await waitFor(() => expect(result.current.processing).toBe(0));
    expect(turns.flat()).toEqual(said);
    expect(turns.length).toBe(3);
    for (const turn of turns) expect(turn.length).toBeLessThanOrEqual(600);
    for (const turn of turns.slice(0, -1)) expect(turn.at(-1)).toMatch(/\.$/);
  });

  it("sends an ordinary comment as one turn", async () => {
    const { turns, result } = setup();
    act(() => result.current.sendText("Joel cut deep. Great timing."));
    await waitFor(() => expect(turns).toEqual([["Joel", "cut", "deep.", "Great", "timing."]]));
  });
});
