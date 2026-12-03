import { describe, expect, it } from "vitest";
import { FIELDS, IDENTITY, type FrameMapping, type Mat3 } from "./field";
import { markedShirt, MIN_MAPPED_BOXES, offField, offFieldTracks, shirtGroups, shirtTracks } from "./game-setup";
import type { TrackingFrame } from "./schema";

const usau = FIELDS.usau;

describe("shirt groups", () => {
  const header = {
    tracks: [
      { track_id: 1, team: { label: "A", color_rgb: [200, 200, 210], confidence: 0.9 } },
      { track_id: 2, team: { label: "A", color_rgb: [190, 190, 200], confidence: 0.7 } },
      { track_id: 3, team: { label: "A", color_rgb: [20, 20, 20], confidence: 0.2 } },
      { track_id: 4, team: { label: "B", color_rgb: [40, 30, 30], confidence: 0.8 } },
      { track_id: 5, team: { label: "unknown", confidence: 0 } },
      { track_id: 6, team: null },
    ],
  };
  it("averages the confident tracks' colour per group", () => {
    expect(shirtGroups(header)).toEqual([
      { label: "A", color: [195, 195, 205], tracks: 2 },
      { label: "B", color: [40, 30, 30], tracks: 1 },
    ]);
  });
  it("marks only confident tracks, never skipped ones", () => {
    expect(shirtTracks(header, "A")).toEqual([1, 2]);
    expect(shirtTracks(header, "A", new Set([2]))).toEqual([1]);
  });
  it("reads back which shirt was marked as the other team", () => {
    expect(markedShirt(header, [])).toBeNull();
    expect(markedShirt(header, [4])).toBe("B");
    // A named track is left out when marking, so half the group is enough.
    expect(markedShirt(header, [1])).toBe("A");
    // Marks on boxes outside the confident groups (unsure shirts, no shirt) mark no group.
    expect(markedShirt(header, [3, 5])).toBeNull();
    expect(markedShirt({ tracks: [] }, [1])).toBeNull();
  });
  it("has no groups when the tracker did not split teams", () => {
    expect(shirtGroups({ tracks: [{ track_id: 1, team: null }] })).toEqual([]);
    expect(shirtGroups({})).toEqual([]);
  });
});

describe("off the field", () => {
  it("allows a margin around the lines", () => {
    expect(offField(usau, [-2, 10])).toBe(false);
    expect(offField(usau, [-4, 10])).toBe(true);
    expect(offField(usau, [50, usau.width + 4])).toBe(true);
    expect(offField(usau, [usau.length / 2, usau.width / 2])).toBe(false);
  });

  // Picture x 0..1 is field x 0..200 m, y 0..1 is 0..36 m: feet right of the middle are past the back line.
  const H: Mat3 = [200, 0, 0, 0, 36, 0, 0, 0, 1];
  const map: FrameMapping = { homography: H, anchorId: "a", carrySec: 0 };
  const frame = (t: number, dets: Array<[number, number]>): TrackingFrame =>
    ({ t, dets: dets.map(([id, x]) => ({ track_id: id, box: [x, 0.4, 0.02, 0.05], conf: 0.9 })) }) as unknown as TrackingFrame;

  it("hides people off the field in most mapped frames, never skipped or barely seen ones", () => {
    const frames = Array.from({ length: 10 }, (_, k) =>
      frame(k, [
        [1, 0.2], // on the field throughout
        [2, 0.9], // on the sideline throughout
        [3, k < 7 ? 0.9 : 0.2], // off 70%: kept
        [4, 0.9], // off, but named
        ...(k < MIN_MAPPED_BOXES - 1 ? ([[5, 0.9]] as Array<[number, number]>) : []), // too few boxes
      ]),
    );
    const { trackIds, judged } = offFieldTracks(frames, frames.map(() => map), () => usau, new Set([4]));
    expect(trackIds).toEqual([2]);
    expect(judged).toBe(3);
  });

  it("judges only mapped frames", () => {
    const frames = [frame(0, [[2, 0.9]]), ...Array.from({ length: 6 }, (_, k) => frame(k + 1, [[2, 0.2]]))];
    const mappings = [map, ...frames.slice(1).map(() => ({ homography: IDENTITY, anchorId: "none", carrySec: 0 }))];
    expect(offFieldTracks(frames, mappings, (id) => (id === "a" ? usau : null)).judged).toBe(0);
  });
});
