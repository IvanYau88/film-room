import { describe, expect, it } from "vitest";
import { invert, type Mat3 } from "./field";
import { HEAT_COLS, HEAT_ROWS, heatPixels, playerTotals, ringFromBox, ringOnGrass, throwsOf, type FilmPart } from "./game-view";

const part = (over: Partial<FilmPart>): FilmPart => ({ mappedShare: 1, seconds: 30, players: [], samples: [], field: "wfdf", ...over });
const player = (trackId: number, playerId: string | null, distanceM: number, topSpeedMs: number | null) => ({
  trackId, playerId, team: "A" as const, distanceM, topSpeedMs, mappedSec: 10, coarseSec: 0, jumps: 0, fastRuns: 0,
});

describe("playerTotals", () => {
  const sample = (trackId: number, at: [number, number]) => ({ t: 1, control: null, positions: [{ trackId, team: "A" as const, at }] });
  const parts = [
    part({ players: [player(1, "ana", 40, 6), player(2, "ben", 99, 9)], samples: [sample(1, [1, 1]), sample(2, [50, 20])] }),
    // A new track after a break, named as the same player.
    part({ players: [player(7, "ana", 10, 7.5), player(8, null, 5, null)], samples: [sample(7, [99, 36]), sample(7, [140, 20])] }),
  ];

  it("adds up a named player's tracks, and nobody else's", () => {
    const got = playerTotals(parts, { playerId: "ana" });
    expect(got).toMatchObject({ distanceM: 50, topSpeedMs: 7.5, mappedSec: 20 });
    expect(got.heat[0]).toBe(1);
    expect(got.heat.at(-1)).toBe(1);
    expect(got.heat.reduce((a, b) => a + b)).toBe(2);
  });

  it("reads an unnamed player as their own track, with no speed where none could be read", () => {
    expect(playerTotals(parts, { trackId: 8 })).toMatchObject({ distanceM: 5, topSpeedMs: null });
  });

  it("draws nothing where nobody was", () => {
    const px = heatPixels(Array(HEAT_COLS * HEAT_ROWS).fill(0));
    expect(px).toHaveLength(HEAT_COLS * HEAT_ROWS * 4);
    expect(px.filter((_, k) => k % 4 === 3).every((a) => a === 0)).toBe(true);
    const one = Array(HEAT_COLS * HEAT_ROWS).fill(0);
    one[40] = 3;
    expect(heatPixels(one)[40 * 4 + 3]).toBe(235);
  });
});

describe("throwsOf", () => {
  it("keeps the player's own mapped throws, and says which were caught", () => {
    const t = (flightId: number) => ({ flightId, m: 10, from: [1, 1] as [number, number], to: [9, 9] as [number, number], nearLanding: null });
    const entries = [
      { from: "ana", kind: "complete" as const, flight: 1 },
      { from: "ana", kind: "drop" as const, flight: 2 },
      { from: "ana", kind: "pull" as const, flight: 3 },
      { from: "ben", kind: "complete" as const, flight: 4 },
      { from: "ana", kind: "complete" as const, flight: 5 },
    ];
    expect(throwsOf(entries, "ana", new Map([1, 2, 3, 4].map((id) => [id, t(id)]))).map((x) => x.caught)).toEqual([true, false]);
  });
});

describe("ringOnGrass", () => {
  it("is a circle on the grass, as wide in the picture as the mapping says", () => {
    const h: Mat3 = [100, 0, 0, 0, 50, 0, 0, 0, 1];
    const ring = ringOnGrass([0.5, 0.5], h, invert(h)!)!;
    const xs = ring.map((p) => p[0]);
    const ys = ring.map((p) => p[1]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(0.016);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(0.032);
  });
  it("is a flat oval at the feet where the picture is not mapped", () => {
    const ring = ringFromBox([0.4, 0.4, 0.1, 0.18], 2);
    expect(Math.max(...ring.map((p) => p[0]))).toBeCloseTo(0.49);
    expect(Math.max(...ring.map((p) => p[1]))).toBeCloseTo(0.608);
  });
});
