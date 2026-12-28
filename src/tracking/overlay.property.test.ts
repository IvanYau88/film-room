import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { frameAt } from "./overlay";
import type { OverlayFrame } from "./types";

// Property test for the overlay's frame lookup, rewritten as a binary search in a fix commit (516144d).

describe("the frame to draw at a time", () => {
  const times = fc.uniqueArray(fc.integer({ min: 0, max: 5000 }), { maxLength: 60, size: "max" }).map((ms) => [...ms].sort((a, b) => a - b).map((v) => v / 100));
  const frame = (t: number): OverlayFrame => ({ t, boxes: [{ trackId: 1, box: [t / 100, 0.2, 0.05, 0.1], interp: false, playerId: null, suggestion: null, team: null, opponent: false }] });

  // 516144d: the lookup became a binary search; it must still find the nearest frame within the gap, the earlier
  // of two, as the scan it replaced did.
  it("is the nearest frame within the gap, as looking at every frame finds", () => {
    fc.assert(
      fc.property(times, fc.double({ min: -2, max: 52, noNaN: true }), fc.double({ min: 0, max: 3, noNaN: true }), (ts, t, gap) => {
        const frames = ts.map(frame);
        let best: OverlayFrame | null = null;
        for (const f of frames) if (!best || Math.abs(f.t - t) < Math.abs(best.t - t)) best = f;
        expect(frameAt(frames, t, gap)).toBe(best && Math.abs(best.t - t) <= gap ? best : null);
      }),
    );
  });
});
