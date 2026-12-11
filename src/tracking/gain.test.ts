import { describe, expect, it } from "vitest";
import { BROUGHT_WEIGHT, namingGains } from "./gain";
import type { Box, TrackEnds } from "./labels";
import { DEFAULT_LINKS } from "./links";

const box = (x: number, y: number): Box => [x, y, 0.02, 0.05];
const track = (trackId: number, firstT: number, lastT: number, first: Box, last: Box): TrackEnds => ({
  trackId,
  firstT,
  lastT,
  firstBox: first,
  lastBox: last,
  lastVel: [0, 0],
  team: null,
});

describe("namingGains", () => {
  // 1 breaks at 10 s and 2 starts where it ended a moment later: naming 1 brings 2. 3 is alone, a bit longer.
  const one = track(1, 0, 10, box(0.3, 0.5), box(0.3, 0.5));
  const two = track(2, 10.3, 40, box(0.301, 0.5), box(0.6, 0.5));
  const three = track(3, 0, 12, box(0.8, 0.2), box(0.8, 0.2));
  const pool = [one, two, three];
  const input = { pool, labels: [], sceneCuts: [], aspect: 16 / 9, params: DEFAULT_LINKS };

  it("counts the seconds a name would bring through its continuation", () => {
    const gains = namingGains([one, three], input);
    const g1 = gains.find((g) => g.trackId === 1)!;
    const g3 = gains.find((g) => g.trackId === 3)!;
    expect(g1.own).toBe(10);
    expect(g1.brought).toBeGreaterThan(20);
    expect(g3.brought).toBe(0);
    // 1 is shorter than 3 but worth more once its continuation counts.
    expect(gains[0]!.trackId).toBe(1);
    expect(g1.total).toBeCloseTo(g1.own + BROUGHT_WEIGHT * g1.brought);
  });

  it("brings nothing a sure suggestion already covers, or a track that cannot be named", () => {
    const sure = new Map([[2, { playerId: "ann", fromTrackId: 9, confidence: 1 }]]);
    expect(namingGains([one], { ...input, current: sure })[0]!.brought).toBe(0);
    expect(namingGains([one], { ...input, notToName: new Set([2]) })[0]!.brought).toBe(0);
  });

  it("never names anyone: the labels it was given are unchanged", () => {
    const labels = [{ id: "x", trackId: 3, playerId: "bo", startT: 0, endT: 12 }];
    namingGains([one], { ...input, labels });
    expect(labels).toHaveLength(1);
  });
});
