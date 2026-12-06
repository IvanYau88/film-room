import { describe, expect, it } from "vitest";
import type { Suggestion, TrackEnds, TrackLabel } from "./labels";
import type { OddName } from "./odd-names";
import { namingQueue } from "./queue";

const track = (trackId: number, firstT: number, lastT: number): TrackEnds => ({
  trackId,
  firstT,
  lastT,
  firstBox: [0.1, 0.1, 0.02, 0.05],
  lastBox: [0.1, 0.1, 0.02, 0.05],
  team: null,
});
const label = (trackId: number, playerId: string, startT: number, endT: number): TrackLabel => ({
  id: `${trackId}-${startT}`,
  trackId,
  playerId,
  startT,
  endT,
});
const guess = (playerId: string, fromTrackId: number, confidence = 0.9): Suggestion => ({ playerId, fromTrackId, confidence });

describe("namingQueue", () => {
  const tracks = [track(1, 0, 20), track(2, 0, 10), track(3, 21, 25), track(4, 0, 12), track(5, 0, 1), track(6, 0, 30), track(7, 0, 8)];
  const labels = [label(1, "ann", 0, 20)];

  it("offers whole unnamed tracks, most film per click first, never hidden, named or tiny ones", () => {
    const q = namingQueue({ tracks, labels, notToName: new Set([6]), suggestions: new Map([[4, guess("bo", 9)]]) });
    // 4 (12 s with a sure guess, worth 16.9) beats 2 (10 s); 5 is too short; 6 hidden; 1 named.
    expect(q.items.map((i) => i.trackId)).toEqual([4, 2, 7, 3]);
    expect(q.remaining).toBe(4);
    expect(q.remainingSec).toBe(12 + 10 + 8 + 4);
  });

  it("adds what a track's name would bring to other tracks, where it was weighed", () => {
    // 4 is worth 16.9 (12 s with a sure guess). 2 (10 s) bringing 20 s is worth 16, still behind; bringing 40 s,
    // 22, ahead.
    const base = { tracks, labels, notToName: new Set([6]), suggestions: new Map([[4, guess("bo", 9)]]) };
    expect(namingQueue({ ...base, brought: new Map([[2, 20]]) }).items.map((i) => i.trackId)).toEqual([4, 2, 7, 3]);
    expect(namingQueue({ ...base, brought: new Map([[2, 40]]) }).items.map((i) => i.trackId)).toEqual([2, 4, 7, 3]);
  });

  it("puts the continuation of the track just named first, then checks, and leaves out skipped tracks", () => {
    const odd: OddName = { trackId: 1, playerId: "ann", likePlayerId: "cy", ratio: 2, startT: 0, endT: 20, fromTrackStart: true, toTrackEnd: true };
    const q = namingQueue({
      tracks,
      labels,
      notToName: new Set(),
      suggestions: new Map([[3, guess("ann", 1, 0.5)]]),
      odd: [odd],
      after: 1,
      skip: new Set([2]),
    });
    expect(q.items.map((i) => [i.kind, i.trackId])).toEqual([
      ["name", 3],
      ["check", 1],
      ["name", 6],
      ["name", 4],
      ["name", 7],
    ]);
    expect(q.items[0]).toMatchObject({ follows: true });
    // Skipped tracks still count as left to name.
    expect(q.remaining).toBe(5);
  });
});

describe("namingQueue and the other team", () => {
  it("sends tracks that are probably the other team last, and lists the very likely ones to mark at once", () => {
    const tracks = [track(1, 0, 20), track(2, 0, 10), track(3, 0, 12)];
    const q = namingQueue({
      tracks,
      labels: [],
      notToName: new Set(),
      suggestions: new Map(),
      opponentScore: new Map([
        [1, 0.95],
        [3, 0.72],
      ]),
    });
    expect(q.items.map((i) => [i.trackId, i.kind === "name" && (i.likelyOpponent ?? false)])).toEqual([
      [2, false],
      [1, true],
      [3, true],
    ]);
    expect(q.likelyOpponents).toEqual({ trackIds: [1], seconds: 20 });
  });
});
