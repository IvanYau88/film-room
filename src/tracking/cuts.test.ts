import { describe, expect, it } from "vitest";
import { cutsOnPath, detectCuts, possessionFromFlights } from "./cuts";
import { smoothPath } from "./field-metrics";
import type { FieldSpec, FrameMapping } from "./field";
import type { TrackingFrame } from "./schema";

const HZ = 15;

/** A player along x: standing, a burst at `accel` m/s² up to `top` m/s, a run, then slowing to a stop. */
function run(accel = 6, top = 7, startAt = 2, seconds = 8, y = 10) {
  const pts: { t: number; p: [number, number] }[] = [];
  let x = 20;
  let v = 0;
  for (let k = 0; k <= seconds * HZ; k++) {
    const t = k / HZ;
    pts.push({ t, p: [x, y] });
    if (t >= startAt && t < startAt + 3) v = Math.min(top, v + accel / HZ);
    else if (t >= startAt + 3) v = Math.max(0, v - 5 / HZ);
    x += v / HZ;
  }
  return pts;
}

describe("cutsOnPath", () => {
  it("finds one cut where a standing player bursts into a run", () => {
    const cuts = cutsOnPath(4, smoothPath(run()));
    expect(cuts).toHaveLength(1);
    const c = cuts[0]!;
    expect(c.startT).toBeGreaterThan(1.5);
    expect(c.startT).toBeLessThan(2.4);
    expect(c.peakSpeedMs).toBeGreaterThan(6);
    expect(c.distanceM).toBeGreaterThan(8);
    expect(c.to[0]).toBeGreaterThan(c.from[0]);
  });

  it("ignores a slow jog and jitter", () => {
    expect(cutsOnPath(4, smoothPath(run(1.5, 3)))).toEqual([]);
    const jitter = Array.from({ length: 120 }, (_, k) => ({ t: k / HZ, p: [30 + 0.05 * Math.sin(k * 2.1), 10 + 0.05 * Math.cos(k * 1.7)] as [number, number] }));
    expect(cutsOnPath(4, smoothPath(jitter))).toEqual([]);
  });

  it("skips a player who held the disc in the 2 s before", () => {
    expect(cutsOnPath(4, smoothPath(run()), [{ trackId: 4, fromT: 0, toT: 1.5 }])).toEqual([]);
    expect(cutsOnPath(4, smoothPath(run()), [{ trackId: 9, fromT: 0, toT: 1.5 }])).toHaveLength(1);
  });
});

describe("detectCuts", () => {
  const field: FieldSpec = { id: "usau", length: 100, width: 37 } as FieldSpec;
  // Frame coordinates are field metres / 100 so an identity-like mapping (scale 100) puts them back.
  const mapping = { anchorId: "a", homography: [100, 0, 0, 0, 100, 0, 0, 0, 1] } as unknown as FrameMapping;

  it("measures how far the cutter got from the nearest opponent", () => {
    const cutter = run();
    const frames: TrackingFrame[] = cutter.map(({ t, p }) => ({
      t,
      dets: [
        { track_id: 1, box: [p[0] / 100 - 0.002, p[1] / 100 - 0.01, 0.004, 0.01], conf: 0.9 },
        // A defender who stays where the cut started.
        { track_id: 2, box: [21 / 100 - 0.002, 10 / 100 - 0.01, 0.004, 0.01], conf: 0.9 },
      ],
    })) as unknown as TrackingFrame[];
    const cuts = detectCuts({ frames, mappings: frames.map(() => mapping), field, teams: new Map([[1, "A"], [2, "B"]]) });
    expect(cuts).toHaveLength(1);
    expect(cuts[0]!.trackId).toBe(1);
    expect(cuts[0]!.separationStartM!).toBeLessThan(2);
    expect(cuts[0]!.separationEndM!).toBeGreaterThan(8);
  });

  it("keeps a real cut intact across a single-frame bad-box glitch", () => {
    const cutter = run();
    // Inject a 1-frame 8m tracking glitch right in the middle of the cut.
    const frames: TrackingFrame[] = cutter.map(({ t, p }, idx) => {
      const pos: [number, number] = idx === 45 ? [p[0] + 8, p[1] + 8] : p;
      return {
        t,
        dets: [{ track_id: 1, box: [pos[0] / 100 - 0.002, pos[1] / 100 - 0.01, 0.004, 0.01], conf: 0.9 }],
      };
    }) as unknown as TrackingFrame[];
    const cuts = detectCuts({ frames, mappings: frames.map(() => mapping), field, teams: new Map([[1, "A"]]) });
    expect(cuts).toHaveLength(1);
    expect(cuts[0]!.distanceM).toBeGreaterThan(8);
  });
});

describe("possessionFromFlights", () => {
  it("has the thrower before the release and the receiver after the catch, with the coach's thrower pick first", () => {
    const flights = [{ flight_id: 3, first_t: 10.2, last_t: 11.5, thrower_track_id: 4, receiver_track_id: 7, release: { t: 10 } }];
    expect(possessionFromFlights(flights)).toEqual([
      { trackId: 4, fromT: 4, toT: 10 },
      { trackId: 7, fromT: 11.5, toT: 15.5 },
    ]);
    expect(possessionFromFlights(flights, { "3": 9 })[0]!.trackId).toBe(9);
  });
});
