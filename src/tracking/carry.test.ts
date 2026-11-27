import { describe, expect, it } from "vitest";
import { carriedHidden, carryNames, sameTracking } from "./carry";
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

describe("carryNames", () => {
  const P1 = "p1";
  const P2 = "p2";
  // Two players walking right, 15 frames a second for 2 s; boxes 0.02 x 0.05.
  const at = (x: number) => [x, 0.5, 0.02, 0.05];
  const frames = (ids: (k: number) => [number, number]) =>
    Array.from({ length: 30 }, (_, k) => {
      const t = k / 15;
      const [a, b] = ids(k);
      return { t, dets: [{ track_id: a, box: at(0.1 + 0.002 * k) }, { track_id: b, box: at(0.5 + 0.002 * k) }] };
    });

  it("moves each name to the new track in the same place, over the whole track", () => {
    const old = frames(() => [1, 2]);
    const next = frames(() => [7, 9]).map((f) => ({ ...f, t: f.t + 0.01 }));
    const out = carryNames(old, next, [
      { trackId: 1, playerId: P1, startT: 0, endT: 2 },
      { trackId: 2, playerId: P2, startT: 0, endT: 2 },
    ]);
    expect(out.labels).toEqual([
      { trackId: 7, playerId: P1, startT: 0.01, endT: 29 / 15 + 0.01 },
      { trackId: 9, playerId: P2, startT: 0.01, endT: 29 / 15 + 0.01 },
    ]);
    expect(out.unmatched).toEqual([]);
    expect(out.trackMap.get(1)).toBe(7);
  });

  it("splits a name where the new tracking breaks the track, and names only the old named stretch", () => {
    const old = frames(() => [1, 2]);
    // The new run broke player 1 into tracks 7 (first second) and 8 (second second).
    const next = frames((k) => [k < 15 ? 7 : 8, 9]);
    const out = carryNames(old, next, [{ trackId: 1, playerId: P1, startT: 0, endT: 2 }]);
    expect(out.labels.map((l) => [l.trackId, l.playerId])).toEqual([
      [7, P1],
      [8, P1],
    ]);
  });

  it("follows a swap in the new run as two stretches", () => {
    const old = frames(() => [1, 2]);
    // The new run swapped the ids halfway: track 7 is player 1 then player 2.
    const next = frames((k) => (k < 15 ? [7, 9] : [9, 7]));
    const out = carryNames(old, next, [
      { trackId: 1, playerId: P1, startT: 0, endT: 2 },
      { trackId: 2, playerId: P2, startT: 0, endT: 2 },
    ]);
    const on7 = out.labels.filter((l) => l.trackId === 7).map((l) => l.playerId);
    expect(on7).toEqual([P1, P2]);
  });

  it("carries nothing it cannot place, and lists it", () => {
    const old = frames(() => [1, 2]);
    const elsewhere = frames(() => [7, 9]).map((f) => ({ ...f, dets: f.dets.map((d) => ({ ...d, box: [0.9, 0.1, 0.02, 0.05] })) }));
    const label = { trackId: 1, playerId: P1, startT: 0, endT: 2 };
    const out = carryNames(old, elsewhere, [label]);
    expect(out.labels).toEqual([]);
    expect(out.unmatched).toEqual([label]);
  });
});
