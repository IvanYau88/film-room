import { describe, expect, it } from "vitest";
import type { Box, TrackEnds } from "./labels";
import { chainReach } from "./reach";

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

describe("chainReach", () => {
  it("adds the tracks a track clearly breaks into", () => {
    const r = chainReach([track(1, 0, 10, 0.3, 0.5), track(2, 10.5, 20, 0.3, 0.5), track(3, 20.5, 25, 0.3, 0.5)], [], ASPECT);
    expect(r.get(1)).toBeCloseTo(10 + 9.5 + 4.5);
    expect(r.get(3)).toBeCloseTo(4.5);
  });

  it("does not carry across a cut or to a track far away", () => {
    const r = chainReach([track(1, 0, 10, 0.3, 0.5), track(2, 10.5, 20, 0.3, 0.5), track(3, 10.5, 20, 0.9, 0.1)], [10.2], ASPECT);
    expect(r.get(1)).toBeCloseTo(10);
    const far = chainReach([track(1, 0, 10, 0.1, 0.5), track(3, 10.5, 20, 0.9, 0.1)], [], ASPECT);
    expect(far.get(1)).toBeCloseTo(10);
  });

  it("follows only one of two tracks that could continue one", () => {
    // Two tracks start on the same spot: each is the other's rival, only one is the best link.
    const r = chainReach([track(1, 0, 10, 0.3, 0.5), track(2, 10.5, 20, 0.3, 0.5), track(3, 10.5, 20, 0.3, 0.5)], [], ASPECT);
    expect(r.get(1)).toBeCloseTo(19.5);
  });
});
