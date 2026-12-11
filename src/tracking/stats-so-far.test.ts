import { describe, expect, it } from "vitest";
import type { TrackLabel } from "./labels";
import { statsSoFar } from "./stats-so-far";
import type { Throw } from "./throws";

const label = (trackId: number, playerId: string, startT: number, endT: number): TrackLabel => ({ id: `l${trackId}`, trackId, playerId, startT, endT });
const thrown = (flightId: number, thrower: string | null, receiver: string | null, incomplete = false): Throw => ({
  flightId,
  startSec: flightId,
  endSec: flightId + 1,
  releaseSec: null,
  points: [],
  thrower: { trackId: 1, playerId: thrower },
  throwerCandidates: [],
  throwerPicked: false,
  receiver: { trackId: incomplete ? null : 2, playerId: receiver },
  receiverPicked: incomplete,
  incomplete,
  nextThrower: null,
});

describe("statsSoFar", () => {
  it("counts each player's clips, throws and catches from the names", () => {
    const s = statsSoFar({
      // Ana on screen 0-10 s and 40-50 s of the file, Bo 5-15 s.
      labels: [label(1, "ana", 0, 10), label(3, "ana", 40, 50), label(2, "bo", 5, 15)],
      throws: [thrown(1, "ana", "bo"), thrown(2, "bo", "ana"), thrown(3, "ana", null), thrown(4, "bo", null, true)],
      // The video starts 100 s before the file: clips at 102-104 (Ana), 108-112 (both), 120-130 (nobody).
      clips: [
        { startSec: 102, endSec: 104 },
        { startSec: 108, endSec: 112 },
        { startSec: 120, endSec: 130 },
      ],
      offsetSec: 100,
      namedSec: 30,
      trackedSec: 120,
    });
    expect(s.namedPct).toBe(25);
    expect(s.players).toEqual([
      { playerId: "ana", clips: 2, throws: 2, catches: 1 },
      { playerId: "bo", clips: 1, throws: 2, catches: 1 },
    ]);
  });

  it("is empty with nothing named", () => {
    const s = statsSoFar({ labels: [], throws: [thrown(1, null, null)], clips: [{ startSec: 0, endSec: 5 }], offsetSec: 0, namedSec: 0, trackedSec: 0 });
    expect(s).toEqual({ namedPct: 0, players: [] });
  });
});
