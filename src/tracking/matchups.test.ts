import { describe, expect, it } from "vitest";
import type { FieldSample } from "./field-metrics";
import type { TrackLabel } from "./labels";
import { addMatchups, matchups, namer } from "./matchups";

const label = (trackId: number, playerId: string, startT = 0, endT = 100): TrackLabel => ({ id: `${trackId}`, trackId, playerId, startT, endT });

describe("matchups", () => {
  const nameAt = namer([label(1, "joel"), label(2, "rory"), label(3, "kofi"), label(4, "otis", 0, 1)]);
  const sample = (t: number, positions: FieldSample["positions"]): FieldSample => ({ t, positions, control: null });

  it("counts each named player's nearest named opponent within reach", () => {
    const samples = [
      // Joel (A) beside Rory (B); Kofi (A) 20 m away from everyone.
      sample(0, [
        { trackId: 1, team: "A", at: [10, 10] },
        { trackId: 2, team: "B", at: [12, 10] },
        { trackId: 3, team: "A", at: [40, 10] },
      ]),
      sample(0.5, [
        { trackId: 1, team: "A", at: [10, 10] },
        { trackId: 2, team: "B", at: [11, 10] },
      ]),
    ];
    expect(matchups(samples, nameAt)).toEqual([
      { playerId: "joel", opponentId: "rory", sec: 1 },
      { playerId: "rory", opponentId: "joel", sec: 1 },
    ]);
  });

  it("skips unnamed and unknown-team players, and does not pass over an unnamed nearest opponent", () => {
    const samples = [
      sample(5, [
        { trackId: 1, team: "A", at: [10, 10] },
        // Otis's name ends at 1 s: unnamed here, and nearest to Joel.
        { trackId: 4, team: "B", at: [11, 10] },
        { trackId: 2, team: "B", at: [13, 10] },
        { trackId: 3, team: null, at: [10, 11] },
      ]),
    ];
    // Rory's nearest opponent is Joel (3 m); Joel's nearest is the unnamed track, so Joel has none.
    expect(matchups(samples, nameAt)).toEqual([{ playerId: "rory", opponentId: "joel", sec: 0.5 }]);
  });

  it("adds windows together", () => {
    expect(
      addMatchups([
        [{ playerId: "joel", opponentId: "rory", sec: 2 }],
        [
          { playerId: "joel", opponentId: "rory", sec: 3 },
          { playerId: "kofi", opponentId: "rory", sec: 1 },
        ],
      ]),
    ).toEqual([
      { playerId: "joel", opponentId: "rory", sec: 5 },
      { playerId: "kofi", opponentId: "rory", sec: 1 },
    ]);
  });
});
