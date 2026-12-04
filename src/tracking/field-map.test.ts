import { describe, expect, it } from "vitest";
import { FIELDS, type FrameMapping } from "./field";
import { buildFieldMap, discOnMap, markPairs, playersAt, type MapFlight, type MapFrame, type MapPlayer } from "./field-map";
import type { TrackingFrame } from "./schema";

const field = FIELDS.wfdf;
// Normalized picture points times 100 are metres: the picture is a 100 x 100 m patch from the back line.
const mapping = { anchorId: "a", carrySec: 0, homography: [100, 0, 0, 0, 100, 0, 0, 0, 1] } as unknown as FrameMapping;

/** A frame with people standing at (x, y) metres: boxes whose feet are there. */
function frame(t: number, people: [number, number, number][]): TrackingFrame {
  return {
    t,
    dets: people.map(([id, x, y]) => ({ track_id: id, box: [x / 100 - 0.005, y / 100 - 0.02, 0.01, 0.02], score: 0.9 })),
  } as unknown as TrackingFrame;
}

const p = (trackId: number, team: MapPlayer["team"], x: number, y: number): MapPlayer => ({ trackId, team, playerId: null, at: [x, y] });

describe("field map", () => {
  it("places everyone in play in field metres, at most ten times a second, on the YouTube clock", () => {
    const frames = Array.from({ length: 31 }, (_, k) => frame(k / 30, [[1, 20, 10], [2, 22, 11], [3, 50, 18], [9, 50, 90]]));
    const map = buildFieldMap({
      frames,
      mappings: frames.map(() => mapping),
      field,
      teams: new Map([[1, "A"], [2, "B"], [3, "A"]]),
      nameAt: (id) => (id === 1 ? "ana" : null),
      inPlay: frames.map(() => new Set([1, 2, 9])),
      hidden: new Set([2]),
      offsetSec: 5,
      flights: [],
    });
    expect(map.frames.length).toBe(10);
    expect(map.frames[0]!.t).toBe(5);
    // Track 2 is hidden, 3 is not in play, 9 is far off the field.
    expect(map.frames[0]!.players).toEqual([{ trackId: 1, team: "A", playerId: "ana", at: [20, 10] }]);
  });

  it("leaves out frames with no mapping and projects the disc onto the field", () => {
    const frames = [frame(0, [[1, 20, 10]]), frame(0.5, [[1, 21, 10]]), frame(1, [[1, 22, 10]])];
    const map = buildFieldMap({
      frames,
      mappings: [mapping, null, mapping],
      field,
      teams: new Map(),
      nameAt: () => null,
      offsetSec: 0,
      flights: [
        { flight_id: 4, first_t: 0, last_t: 1, points: [{ t: 0, xy: [0.3, 0.2] }, { t: 1, xy: [0.4, 0.2] }], receiver_track_id: 1 },
        { flight_id: 5, first_t: 50, last_t: 51, points: [{ t: 50, xy: [0.3, 0.2] }, { t: 51, xy: [0.4, 0.2] }], receiver_track_id: null },
      ],
    });
    expect(map.frames.map((f) => f.t)).toEqual([0, 1]);
    expect(map.flights).toEqual([{ flightId: 4, receiverTrackId: 1, points: [{ t: 0, at: [30, 20] }, { t: 1, at: [40, 20] }] }]);
  });

  it("glides players between position frames and drops ones too old to draw", () => {
    const frames: MapFrame[] = [
      { t: 10, players: [p(1, "A", 10, 10), p(2, "B", 30, 30)] },
      { t: 10.5, players: [p(1, "A", 20, 10)] },
    ];
    const mid = playersAt(frames, 10.25);
    expect(mid.find((x) => x.trackId === 1)!.at).toEqual([15, 10]);
    expect(playersAt(frames, 10.4).map((x) => x.trackId)).toEqual([1]);
    expect(playersAt(frames, 13)).toEqual([]);
    expect(playersAt([], 1)).toEqual([]);
  });

  it("pairs each player with the opponent marking them, once, within five metres", () => {
    const pairs = markPairs([p(1, "A", 10, 10), p(2, "B", 11, 10), p(3, "A", 40, 20), p(4, "B", 60, 20), p(5, null, 10.5, 10)]);
    expect(pairs.map(([a, b]) => [a.trackId, b.trackId])).toEqual([[1, 2]]);
  });

  it("draws the disc in flight with a trail, then with the catcher until the next throw", () => {
    const flights: MapFlight[] = [
      { flightId: 1, receiverTrackId: 7, points: [{ t: 10, at: [10, 10] }, { t: 10.5, at: [15, 10] }, { t: 11, at: [20, 10] }] },
      { flightId: 2, receiverTrackId: null, points: [{ t: 14, at: [30, 10] }, { t: 15, at: [40, 10] }] },
    ];
    const players = [p(7, "A", 21, 11)];
    const flying = discOnMap(flights, players, 10.75)!;
    expect(flying.flying).toBe(true);
    expect(flying.at).toEqual([17.5, 10]);
    expect(flying.trail).toEqual([[10, 10], [15, 10], [17.5, 10]]);
    expect(discOnMap(flights, players, 12)).toEqual({ at: [21, 11], trail: [], flying: false });
    expect(discOnMap(flights, [], 12)).toBeNull();
    expect(discOnMap(flights, players, 9)).toBeNull();
    // After the second flight nobody is known to have caught it.
    expect(discOnMap(flights, players, 16)).toBeNull();
  });
});
