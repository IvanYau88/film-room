import { describe, expect, it } from "vitest";
import type { TrackEnds } from "./labels";
import { opponentScores, VERY_LIKELY } from "./opponent-guess";

const track = (trackId: number, team: "A" | "B", look: number[]): TrackEnds => ({
  trackId,
  firstT: 0,
  lastT: 5,
  firstBox: [0.1, 0.1, 0.02, 0.05],
  lastBox: [0.1, 0.1, 0.02, 0.05],
  team,
  look,
});

describe("opponentScores", () => {
  // Ours wear B and look like [0, 1]; theirs wear A and look like [1, 0].
  const ours = Array.from({ length: 10 }, (_, i) => track(i + 1, "B", [0, 1 + i / 100]));
  const theirs = Array.from({ length: 10 }, (_, i) => track(i + 101, "A", [1 + i / 100, 0]));
  const answered = { ours: new Set(ours.map((t) => t.trackId)), theirs: new Set(theirs.map((t) => t.trackId)) };

  it("scores an unanswered track by looks and shirt colour", () => {
    const them = track(500, "A", [1.05, 0.01]);
    const us = track(501, "B", [0.01, 1.05]);
    const mixed = track(502, "A", [0.01, 1.05]); // our player in the other team's colour
    const s = opponentScores([...ours, ...theirs, them, us, mixed], answered.ours, answered.theirs);
    expect(s.get(500)).toBeGreaterThanOrEqual(VERY_LIKELY);
    expect(s.get(501)).toBeLessThan(0.2);
    expect(s.get(502)).toBeLessThan(0.5);
    expect(s.has(1)).toBe(false);
  });

  it("guesses nothing until both sides have enough answers", () => {
    const s = opponentScores([...ours.slice(0, 3), ...theirs, track(500, "A", [1, 0])], new Set([1, 2, 3]), answered.theirs);
    expect(s.size).toBe(0);
  });
});
