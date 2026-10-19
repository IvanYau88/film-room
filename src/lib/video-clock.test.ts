import { describe, expect, it } from "vitest";
import { VideoClockLog } from "./video-clock";

function log(samples: Array<[number, number]>) {
  const l = new VideoClockLog();
  for (const [a, v] of samples) l.add(a, v);
  return l;
}

describe("VideoClockLog", () => {
  it("tracks playback at normal speed", () => {
    const l = log([[0, 100], [1, 101], [2, 102]]);
    expect(l.videoTimeAt(0.5)).toBeCloseTo(100.5);
    expect(l.videoTimeAt(1.5)).toBeCloseTo(101.5);
  });

  it("holds the video time while paused", () => {
    const l = log([[0, 100], [1, 101], [2, 101], [3, 101], [4, 102]]);
    expect(l.videoTimeAt(2.5)).toBeCloseTo(101);
  });

  it("does not smear a seek across the samples around it", () => {
    const l = log([[0, 100], [1, 101], [2, 40], [3, 41]]);
    expect(l.videoTimeAt(1.5)).toBe(101);
    expect(l.videoTimeAt(2.5)).toBeCloseTo(40.5);
  });

  it("clamps outside the sampled window", () => {
    const l = log([[1, 10], [2, 11]]);
    expect(l.videoTimeAt(0)).toBe(10);
    expect(l.videoTimeAt(99)).toBe(11);
  });

  it("returns 0 with no samples", () => {
    expect(new VideoClockLog().videoTimeAt(3)).toBe(0);
  });

  it("prunes old samples but keeps one to interpolate from", () => {
    const l = log([[0, 0], [1, 1], [2, 2], [3, 3]]);
    l.prune(2.5);
    expect(l.size).toBe(2);
    expect(l.videoTimeAt(2.5)).toBeCloseTo(2.5);
  });
});
