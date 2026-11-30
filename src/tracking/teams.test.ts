import { describe, expect, it } from "vitest";
import type { TrackEnds, TrackLabel } from "./labels";
import { trackTeams } from "./teams";

const track = (trackId: number, team: TrackEnds["team"]): TrackEnds => ({
  trackId,
  firstT: 0,
  lastT: 10,
  firstBox: [0, 0, 0.1, 0.1],
  lastBox: [0, 0, 0.1, 0.1],
  team,
});
const label = (trackId: number): TrackLabel => ({ id: `l${trackId}`, trackId, playerId: "p", startT: 0, endT: 10 });

describe("trackTeams", () => {
  const tracks = [track(1, "B"), track(2, "B"), track(3, "A"), track(4, "A"), track(5, "unknown"), track(6, null)];

  it("keeps the shirt-colour estimate without opponent marks", () => {
    expect([...trackTeams(tracks, [label(1)], [])]).toEqual([
      [1, "B"],
      [2, "B"],
      [3, "A"],
      [4, "A"],
      [5, null],
      [6, null],
    ]);
  });

  it("puts named tracks on our side and marked ones on theirs, our side being our names' colour", () => {
    const teams = trackTeams(tracks, [label(1), label(2), label(5)], [3, 6]);
    expect(teams.get(1)).toBe("B");
    expect(teams.get(5)).toBe("B");
    expect(teams.get(3)).toBe("A");
    expect(teams.get(6)).toBe("A");
    // Neither named nor marked: the colour estimate.
    expect(teams.get(2)).toBe("B");
    expect(teams.get(4)).toBe("A");
  });

  it("trusts a mark over the colour", () => {
    const teams = trackTeams(tracks, [label(3), label(4)], [1]);
    expect(teams.get(3)).toBe("A");
    expect(teams.get(1)).toBe("B");
    const flipped = trackTeams(tracks, [label(3), label(4)], [4]);
    expect(flipped.get(4)).toBe("B");
    expect(flipped.get(3)).toBe("A");
  });
});
