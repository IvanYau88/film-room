import { describe, expect, it } from "vitest";
import type { Box, TrackEnds, TrackLabel } from "./labels";
import { DEFAULT_LINKS } from "./links";
import { replayNaming } from "./replay";

const ASPECT = 16 / 9;
const box = (cx: number, cy: number, h = 0.1): Box => [cx - h / 3 / ASPECT, cy - h / 2, h / 3 / ASPECT, h];
const track = (trackId: number, firstT: number, lastT: number, cx: number, cy: number): TrackEnds => ({
  trackId,
  firstT,
  lastT,
  firstBox: box(cx, cy),
  lastBox: box(cx, cy),
  lastVel: [0, 0],
  team: null,
});
const label = (trackId: number, playerId: string, startT: number, endT: number): TrackLabel => ({
  id: `l${trackId}`,
  trackId,
  playerId,
  startT,
  endT,
});

describe("replayNaming", () => {
  // Two players, far apart, each broken into three tracks on the same spot.
  const tracks = [
    track(1, 0, 10, 0.2, 0.5),
    track(2, 10.5, 20, 0.2, 0.5),
    track(3, 20.5, 30, 0.2, 0.5),
    track(4, 0, 10, 0.8, 0.5),
    track(5, 10.5, 20, 0.8, 0.5),
    track(6, 20.5, 30, 0.8, 0.5),
    track(7, 0, 30, 0.5, 0.1),
  ];
  const labels = tracks
    .filter((t) => t.trackId <= 6)
    .map((t) => label(t.trackId, t.trackId <= 3 ? "ana" : "bo", t.firstT, t.lastT));

  it("names the first track of each player by hand and accepts the breaks", () => {
    const r = replayNaming(tracks, labels, [], ASPECT);
    expect(r).toMatchObject({ named: 6, byHand: 2, accepted: 4, wrong: 0, shotsDone: 1, shots: 1, firstInShot: 2, firstAccepted: 0 });
    expect(r.clicks).toBe(2 * 2 + 4);
  });

  it("names everything by hand when nothing is suggested", () => {
    const r = replayNaming(tracks, labels, [], ASPECT, { ...DEFAULT_LINKS, maxGapSec: 0.1 });
    expect(r).toMatchObject({ named: 6, byHand: 6, accepted: 0 });
  });

  it("leaves hidden tracks and tracks the coach never named out of the count", () => {
    const r = replayNaming(tracks, labels, [], ASPECT, DEFAULT_LINKS, { hidden: new Set([3]) });
    expect(r.named).toBe(5);
  });

  it("stops at the deadline", () => {
    const r = replayNaming(tracks, labels, [15], ASPECT, DEFAULT_LINKS, { deadline: Date.now() - 1 });
    expect(r).toMatchObject({ shotsDone: 0, shots: 2, named: 0 });
  });
});
