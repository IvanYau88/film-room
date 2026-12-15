import { describe, expect, it } from "vitest";
import { FIELDS, invert, type Mat3 } from "./field";
import { HEAT_COLS, HEAT_ROWS, cardRuns, heatPixels, playerReadings, playerTotals, playsThrough, ringFromBox, ringOnGrass, throwsOf, type CardRun } from "./game-view";
import { fieldMetrics, type MetricsInput } from "./field-metrics";
import { blankPlay } from "./analytics";

describe("playerTotals", () => {
  const runs: CardRun[] = [
    { trackId: 1, playerId: "ana", readings: [[10, 40, 10, 6, 0]] },
    { trackId: 2, playerId: "ben", readings: [[10, 99, 10, 9, 10]] },
    { trackId: 7, playerId: "ana", readings: [[30, 10, 10, 7.5, HEAT_COLS * HEAT_ROWS - 1]] },
    { trackId: 8, playerId: null, readings: [[30, 5, 10, null, null]] },
  ];

  it("adds up a named player's tracks, and nobody else's", () => {
    const readings = playerReadings(runs, { playerId: "ana" });
    const got = playerTotals(readings);
    const back = playerTotals(readings, 12);
    expect(back).toMatchObject({ distanceM: 40, topSpeedMs: 6, mappedSec: 10 });
    expect(back.heat.at(-1)).toBe(0);
    expect(got).toMatchObject({ distanceM: 50, topSpeedMs: 7.5, mappedSec: 20 });
    expect(got.heat[0]).toBe(1);
    expect(got.heat.at(-1)).toBe(1);
    expect(got.heat.reduce((a, b) => a + b)).toBe(2);
  });

  it("reads an unnamed player as their own track, with no speed where none could be read", () => {
    expect(playerTotals(playerReadings(runs, { trackId: 8 }))).toMatchObject({ distanceM: 5, topSpeedMs: null });
  });

  it("keeps the Stats distance and speed, applies the video offset, and splits a corrected identity", () => {
    const frames: MetricsInput["frames"] = Array.from({ length: 41 }, (_, k) => ({
      i: k, t: k / 10, dets: [{ track_id: 3, box: [0.2 + k * .005, .3, .02, .05], conf: .9 }],
    }));
    const input: MetricsInput = {
      frames, mappings: frames.map(() => ({ anchorId: "a", carrySec: 0, homography: [100, 0, 0, 0, 37, 0, 0, 0, 1] })),
      field: FIELDS.wfdf, teams: new Map([[3, "A"]]),
    };
    const metrics = fieldMetrics(input).players[0]!;
    const path = playerReadings(cardRuns(input, () => "ana", 465), { playerId: "ana" });
    expect(playerTotals(path, 464).mappedSec).toBe(0);
    expect(playerTotals(path, 466).topSpeedMs).toBeNull();
    const all = playerTotals(path);
    expect(all.distanceM).toBeCloseTo(metrics.distanceM);
    expect(all.topSpeedMs).toBeCloseTo(metrics.topSpeedMs!);
    expect(all.mappedSec).toBeCloseTo(4);
    expect(all.heat.reduce((a, b) => a + b)).toBe(9);
    const split = cardRuns(input, (_, t) => t < 2 ? "ana" : null, 465);
    expect(playerTotals(playerReadings(split, { playerId: "ana" })).mappedSec).toBeCloseTo(1.9);
    expect(playerTotals(playerReadings(split, { trackId: 3 })).mappedSec).toBeCloseTo(2);
  });

  it("waits for the catch to credit the goal and signed yards, even when seeking backwards", () => {
    const goal = { ...blankPlay(466, "a"), end: 468, from: "ana", to: "ben", gain: -4, team: "A" as const, kind: "goal" as const, checked: true, reason: "Reviewed" };
    const log = { entries: [goal], cuts: [] };
    expect(playsThrough(log, 468).players.get("ana")).toMatchObject({ assists: 1, net: -4 });
    expect(playsThrough(log, 468).players.get("ben")?.goals).toBe(1);
    expect(playsThrough(log, 467.9).entries).toEqual([]);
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
      { from: "ana", kind: "complete" as const, flight: 3, reason: "Same throw twice?" },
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
