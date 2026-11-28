import { describe, expect, it } from "vitest";
import type { FieldSample } from "./field-metrics";
import type { TrackLabel } from "./labels";
import { addMatchups, matchups, namer } from "./matchups";

const label = (trackId: number, playerId: string, startT = 0, endT = 100): TrackLabel => ({ id: `${trackId}`, trackId, playerId, startT, endT });

describe("matchups", () => {
  const nameAt = namer([label(1, "josh"), label(2, "ryan"), label(3, "kian"), label(4, "owen", 0, 1)]);
  const sample = (t: number, positions: FieldSample["positions"]): FieldSample => ({ t, positions, control: null });

  it("counts each named player's nearest named opponent within reach", () => {
    const samples = [
      // Josh (A) beside Ryan (B); Kian (A) 20 m away from everyone.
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
      { playerId: "josh", opponentId: "ryan", sec: 1 },
      { playerId: "ryan", opponentId: "josh", sec: 1 },
    ]);
  });

  it("skips unnamed and unknown-team players, and does not pass over an unnamed nearest opponent", () => {
    const samples = [
      sample(5, [
        { trackId: 1, team: "A", at: [10, 10] },
        // Owen's name ends at 1 s: unnamed here, and nearest to Josh.
        { trackId: 4, team: "B", at: [11, 10] },
        { trackId: 2, team: "B", at: [13, 10] },
        { trackId: 3, team: null, at: [10, 11] },
      ]),
    ];
    // Ryan's nearest opponent is Josh (3 m); Josh's nearest is the unnamed track, so Josh has none.
    expect(matchups(samples, nameAt)).toEqual([{ playerId: "ryan", opponentId: "josh", sec: 0.5 }]);
  });

  it("adds windows together", () => {
    expect(
      addMatchups([
        [{ playerId: "josh", opponentId: "ryan", sec: 2 }],
        [
          { playerId: "josh", opponentId: "ryan", sec: 3 },
          { playerId: "kian", opponentId: "ryan", sec: 1 },
        ],
      ]),
    ).toEqual([
      { playerId: "josh", opponentId: "ryan", sec: 5 },
      { playerId: "kian", opponentId: "ryan", sec: 1 },
    ]);
  });
});
