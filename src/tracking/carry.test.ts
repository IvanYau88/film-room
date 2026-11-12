import { describe, expect, it } from "vitest";
import { carriedHidden, sameTracking } from "./carry";
import type { Box, TrackEnds } from "./labels";

const box = (x: number): Box => [x, 0.5, 0.01, 0.03];
const track = (trackId: number, extra: Partial<TrackEnds> = {}): TrackEnds => ({
  trackId,
  firstT: trackId,
  lastT: trackId + 10,
  firstBox: box(0.1 * trackId),
  lastBox: box(0.1 * trackId + 0.05),
  team: null,
  ...extra,
});

describe("sameTracking", () => {
  const old = { jobId: "trk_a", tracks: [track(1), track(2)] };

  it("is true for the same job with every track in the same place, tags aside", () => {
    expect(sameTracking(old, { jobId: "trk_a", tracks: [track(2, { offField: "crowd" }), track(1)] })).toBe(true);
  });

  it("is false for another job, a missing or extra track, or a track that is not the same person", () => {
    expect(sameTracking(old, { jobId: "trk_b", tracks: old.tracks })).toBe(false);
    expect(sameTracking(old, { jobId: "trk_a", tracks: [track(1)] })).toBe(false);
    expect(sameTracking(old, { jobId: "trk_a", tracks: [track(1), track(2), track(3)] })).toBe(false);
    expect(sameTracking(old, { jobId: "trk_a", tracks: [track(1), track(3)] })).toBe(false);
    expect(sameTracking(old, { jobId: "trk_a", tracks: [track(1), track(2, { lastT: 99 })] })).toBe(false);
    expect(sameTracking(old, { jobId: "trk_a", tracks: [track(1), track(2, { firstBox: box(0.9) })] })).toBe(false);
  });
});

describe("carriedHidden", () => {
  it("keeps what is hidden, hides what is newly tagged and leaves a restored suggestion alone", () => {
    const oldTracks = [track(1, { offField: "crowd" }), track(2), track(3, { offField: "stray" }), track(4)];
    // 1 was tagged and is still hidden; 3 was tagged and the coach restored it; 4 is hidden by the coach.
    expect(carriedHidden([1, 4], oldTracks, [1, 2, 3])).toEqual([1, 2, 4]);
  });

  it("shows a hidden suggestion the new result no longer tags, and keeps the coach's marks", () => {
    const oldTracks = [track(1, { offField: "crowd" }), track(2, { offField: "stray" }), track(3)];
    // 1 was tagged and never restored, but the re-tagged copy calls it a player; 3 is hidden by the coach.
    expect(carriedHidden([1, 2, 3], oldTracks, [2])).toEqual([2, 3]);
  });

  it("is the old marks when nothing is tagged", () => {
    expect(carriedHidden([5, 2], [track(2), track(5)], [])).toEqual([2, 5]);
  });
});
