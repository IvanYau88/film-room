import { describe, expect, it } from "vitest";
import { nameConflicts } from "./conflicts";
import type { TrackLabel } from "./labels";

let n = 0;
const label = (trackId: number, playerId: string, startT: number, endT: number): TrackLabel => ({
  id: `l${n++}`,
  trackId,
  playerId,
  startT,
  endT,
});

describe("nameConflicts", () => {
  it("finds one player on two tracks at once, the track already going as the likely jumper", () => {
    const out = nameConflicts([label(36, "cormac", 30, 100.7), label(48, "cormac", 48.3, 100.7), label(12, "cormac", 0, 30.2)]);
    expect(out).toEqual([{ playerId: "cormac", older: 36, newer: 48, startT: 48.3, endT: 100.7 }]);
  });

  it("ignores hand-offs, other players, split labels of one track and hidden tracks", () => {
    const labels = [
      label(1, "a", 0, 10),
      label(2, "a", 9.8, 20),
      label(3, "b", 0, 20),
      label(4, "a", 20, 25),
      label(4, "a", 25, 30),
      label(5, "c", 0, 10),
      label(6, "c", 2, 8),
    ];
    expect(nameConflicts(labels, new Set([6]))).toEqual([]);
  });

  it("reports two tracks once over all the stretches they share, earliest first", () => {
    const out = nameConflicts([
      label(7, "otis", 10, 20),
      label(7, "otis", 30, 40),
      label(8, "otis", 15, 35),
      label(9, "aspen", 1, 5),
      label(10, "aspen", 2, 6),
    ]);
    expect(out).toEqual([
      { playerId: "aspen", older: 9, newer: 10, startT: 2, endT: 5 },
      { playerId: "otis", older: 7, newer: 8, startT: 15, endT: 35 },
    ]);
  });
});
