import { describe, expect, it } from "vitest";
import { IDENTITY, type FrameMapping } from "./field";
import { fieldGaps } from "./field-gaps";

const M: FrameMapping = { homography: IDENTITY, anchorId: "a", carrySec: 0 };

/** Frames every second from 0 to `end`, mapped where `mapped(t)` says. */
function film(end: number, mapped: (t: number) => boolean) {
  const frames = Array.from({ length: end + 1 }, (_, t) => ({ t }));
  return { frames, mappings: frames.map((f) => (mapped(f.t) ? M : null)) };
}

describe("fieldGaps", () => {
  it("lists the unmapped runs between mapped ones", () => {
    const { frames, mappings } = film(60, (t) => t < 10 || (t >= 30 && t < 40));
    const { gaps, mappedShare } = fieldGaps(frames, mappings, [], []);
    expect(gaps).toEqual([
      { start: 10, end: 29, proposed: false },
      { start: 40, end: 60, proposed: false },
    ]);
    expect(mappedShare).toBeCloseTo(20 / 61);
  });

  it("splits a gap at a scene cut", () => {
    const { frames, mappings } = film(40, () => false);
    expect(fieldGaps(frames, mappings, [20.5], []).gaps).toEqual([
      { start: 0, end: 20, proposed: false },
      { start: 21, end: 40, proposed: false },
    ]);
  });

  it("leaves out short runs", () => {
    const { frames, mappings } = film(30, (t) => t < 10 || t > 13);
    expect(fieldGaps(frames, mappings, [], []).gaps).toEqual([]);
  });

  it("says when a proposed anchor waits inside a gap", () => {
    const { frames, mappings } = film(60, (t) => t < 10 || (t >= 30 && t < 40));
    expect(fieldGaps(frames, mappings, [], [15]).gaps.map((g) => g.proposed)).toEqual([true, false]);
  });

  it("is all gap with no anchors and nothing with no frames", () => {
    const { frames, mappings } = film(20, () => false);
    expect(fieldGaps(frames, mappings, [], []).gaps).toEqual([{ start: 0, end: 20, proposed: false }]);
    expect(fieldGaps([], [], [], [])).toEqual({ gaps: [], mappedShare: 0 });
  });
});
