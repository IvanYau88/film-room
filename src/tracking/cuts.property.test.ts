import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { cutsOnPath } from "./cuts";
import type { Vec2 } from "./field";

// Property test for a bug fixed in finding cuts: the rule the fix set, for any run.

const HZ = 15;

/** A player who stands, bursts away at some acceleration up to a top speed, holds it, then slows to a stop. */
const burst = fc.record({
  standFrames: fc.integer({ min: 8, max: 25 }),
  accel: fc.double({ min: 2, max: 12, noNaN: true }),
  top: fc.double({ min: 2.5, max: 9, noNaN: true }),
  holdFrames: fc.integer({ min: 5, max: 30 }),
  brake: fc.double({ min: 2, max: 10, noNaN: true }),
  heading: fc.double({ min: 0, max: 2 * Math.PI, noNaN: true }),
});

function positions({ standFrames, accel, top, holdFrames, brake, heading }: { standFrames: number; accel: number; top: number; holdFrames: number; brake: number; heading: number }): Vec2[] {
  const out: Vec2[] = [];
  let at = 0;
  let v = 0;
  const push = () => out.push([20 + Math.cos(heading) * at, 18 + Math.sin(heading) * at]);
  for (let k = 0; k < standFrames; k++) push();
  while (v < top) {
    v = Math.min(top, v + accel / HZ);
    at += v / HZ;
    push();
  }
  for (let k = 0; k < holdFrames; k++) {
    at += v / HZ;
    push();
  }
  while (v > 0) {
    v = Math.max(0, v - brake / HZ);
    at += v / HZ;
    push();
  }
  for (let k = 0; k < standFrames; k++) push();
  return out;
}

describe("cuts along a run", () => {
  // 516144d: the windows velocity and acceleration are read over were compared to 0.2 s exactly, and three
  // frames at 15 Hz are 0.2 s give or take a rounding error that depends on the time, so the same run read
  // differently from one part of a film to another. Where in the film a run happens must not change the
  // cuts found in it.
  it("are the same cuts wherever in the film the run happens", () => {
    fc.assert(
      fc.property(burst, fc.integer({ min: 1, max: 200_000 }), (run, startFrame) => {
        const pts = positions(run);
        const early = cutsOnPath(1, pts.map((p, k) => ({ t: k / HZ, p })));
        const later = cutsOnPath(1, pts.map((p, k) => ({ t: (startFrame + k) / HZ, p })));
        const shift = startFrame / HZ;
        expect(later.length).toBe(early.length);
        later.forEach((c, n) => {
          const e = early[n]!;
          expect(c.startT - shift).toBeCloseTo(e.startT, 6);
          expect(c.endT - shift).toBeCloseTo(e.endT, 6);
          expect(c.peakSpeedMs).toBeCloseTo(e.peakSpeedMs, 6);
          expect(c.distanceM).toBeCloseTo(e.distanceM, 6);
        });
      }),
    );
  });
});
