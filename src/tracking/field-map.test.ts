import { describe, expect, it } from "vitest";
import { FIELDS, mirrors, type FrameMapping } from "./field";
import { fullyMapped, buildFieldMap, discOnMap, followPath, isFollowed, LANE_RANGE_M, throwsOnField, markPairs, openLanes, playersAt, teamShape, zones, zoneShares, type MapFlight, type MapFrame, type MapPlayer } from "./field-map";
import { hullArea, spaceControl } from "./field-metrics";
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
  it("requires both flight endpoints and a continuous mapping for signed yards", () => {
    const frames = [frame(1,[]), frame(1.5,[]), frame(2,[])];
    const flight = {
      flight_id: 1, first_t: 1, last_t: 2, receiver_track_id: null, thrower_track_id: null,
      points: [{t:1,xy:[0.2,0.1] as const},{t:2,xy:[0.4,0.1] as const}],
    };
    expect(fullyMapped(flight,frames,[mapping,mapping,mapping],field)).toBe(true);
    expect(fullyMapped(flight,frames,[mapping,null,mapping],field)).toBe(false);
    expect(fullyMapped(flight,frames,[mapping,mapping,{...mapping,anchorId:"b"}],field)).toBe(false);
    expect(fullyMapped(flight,frames,[null,mapping,mapping],field)).toBe(false);
  });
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

  it("keeps the camera's left on the left when an anchor's sidelines are the other way round", () => {
    // The same picture, anchored with sideline 1 at the top of the picture and then at the bottom.
    const straight = { anchorId: "a", carrySec: 0, homography: [100, 0, 0, 0, 37, 0, 0, 0, 1] } as unknown as FrameMapping;
    const across = { anchorId: "b", carrySec: 0, homography: [100, 0, 0, 0, -37, 37, 0, 0, 1] } as unknown as FrameMapping;
    expect(mirrors(straight.homography)).toBe(false);
    expect(mirrors(across.homography)).toBe(true);
    const at = (m: FrameMapping) =>
      buildFieldMap({ frames: [frame(0, [[1, 20, 10]])].map((f) => ({ ...f, dets: [{ ...f.dets[0]!, box: [0.195, 0.2, 0.01, 0.05] }] })), mappings: [m], field, teams: new Map(), nameAt: () => null, offsetSec: 0 })
        .frames[0]!.players[0]!.at;
    // Feet at (0.2, 0.25) of the picture: a quarter of the way down, whichever way the anchor was clicked.
    expect(at(straight)).toEqual([20, 9.25]);
    expect(at(across)).toEqual([20, 9.25]);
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
        { flight_id: 4, first_t: 0, last_t: 1, points: [{ t: 0, xy: [0.3, 0.2] }, { t: 1, xy: [0.4, 0.2] }], receiver_track_id: 1, thrower_track_id: 2 },
        { flight_id: 5, first_t: 50, last_t: 51, points: [{ t: 50, xy: [0.3, 0.2] }, { t: 51, xy: [0.4, 0.2] }], receiver_track_id: null, thrower_track_id: null },
      ],
      // The coach picked another thrower: a track wins over the tracker's guess.
      picks: { "4": 3 },
    });
    expect(map.frames.map((f) => f.t)).toEqual([0, 1]);
    expect(map.flights).toEqual([{ flightId: 4, receiverTrackId: 1, throwerTrackId: 3, points: [{ t: 0, at: [30, 20] }, { t: 1, at: [40, 20] }] }]);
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

  it("shows the disc at all times: in flight with a trail, then with the catcher or the next thrower", () => {
    const flights: MapFlight[] = [
      { flightId: 1, receiverTrackId: 7, throwerTrackId: 6, points: [{ t: 10, at: [10, 10] }, { t: 10.5, at: [15, 10] }, { t: 11, at: [20, 10] }] },
      { flightId: 2, receiverTrackId: null, throwerTrackId: 8, points: [{ t: 20, at: [30, 10] }, { t: 21, at: [40, 10] }] },
    ];
    const players = [p(6, "A", 9, 9), p(7, "A", 21, 11), p(8, "A", 29, 9)];
    const flying = discOnMap(flights, players, 10.75)!;
    expect(flying.flying).toBe(true);
    expect(flying.at).toEqual([17.5, 10]);
    expect(flying.trail).toEqual([[10, 10], [15, 10], [17.5, 10]]);
    // Just after the catch: with the catcher. Nearer the next throw: with its thrower.
    expect(discOnMap(flights, players, 12)).toEqual({ at: [21, 11], trail: [], flying: false, holder: 7 });
    expect(discOnMap(flights, players, 18)).toEqual({ at: [29, 9], trail: [], flying: false, holder: 8 });
    // Before the first throw, with its thrower; the holder off the map leaves it where the flight ends.
    expect(discOnMap(flights, players, 5)!.holder).toBe(6);
    expect(discOnMap(flights, [], 12)).toEqual({ at: [20, 10], trail: [], flying: false, holder: null });
    // With no catcher known, whoever stands right where it came down has it.
    const unknown = flights.map((f) => ({ ...f, receiverTrackId: null }));
    expect(discOnMap(unknown, [p(9, "B", 21.5, 10)], 12)!.holder).toBe(9);
    expect(discOnMap(unknown, [p(9, "B", 30, 10)], 12)!.holder).toBeNull();
    // Long after the last throw nothing tells where it is.
    expect(discOnMap(flights, players, 60)).toBeNull();
  });

  it("leaves open cones where no defender is in the way, a near mark cutting off the most", () => {
    const field = { length: 100, width: 37 };
    const from: [number, number] = [50, 18.5];
    const reach = (outline: [number, number][], angle: number) => {
      const k = Math.round(((angle + Math.PI) / (2 * Math.PI)) * outline.length) % outline.length;
      const [x, y] = outline[k]!;
      return Math.hypot(x - from[0], y - from[1]);
    };
    const open = openLanes(from, [], field);
    expect(reach(open, 0)).toBeCloseTo(LANE_RANGE_M, 5);
    // Across the field the sideline comes first.
    expect(reach(open, Math.PI / 2)).toBeCloseTo(18.5, 5);
    // A mark 2 m away upfield closes upfield and a wide cone around it, but not the dump behind.
    const marked = openLanes(from, [[52, 18.5]], field);
    expect(reach(marked, 0)).toBeLessThan(1);
    expect(reach(marked, 0.5)).toBeLessThan(1);
    expect(reach(marked, Math.PI)).toBeCloseTo(LANE_RANGE_M, 5);
    // A deep defender only cuts a narrow lane, and only beyond where they stand.
    const deep = openLanes(from, [[80, 18.5]], field);
    expect(reach(deep, 0)).toBeCloseTo(28.5, 1);
    expect(reach(deep, 0.3)).toBeCloseTo(LANE_RANGE_M, 5);
  });
});

describe("following a player", () => {
  const named = (trackId: number, playerId: string | null, x: number): MapPlayer => ({ trackId, team: "A", playerId, at: [x, 10] });
  // Rory runs +x at 1 m a frame on track 4, then (after a 2 s gap) is on track 9.
  const frames: MapFrame[] = [
    ...[0, 1, 2, 3].map((k) => ({ t: 10 + k / 10, players: [named(4, "rory", k), named(5, null, 50)] })),
    ...[0, 1, 2].map((k) => ({ t: 12.5 + k / 10, players: [named(9, "rory", 20 + k), named(5, null, 50)] })),
  ];

  it("matches a named player across tracks, and an unnamed one by track", () => {
    expect(isFollowed(named(9, "rory", 0), { playerId: "rory" })).toBe(true);
    expect(isFollowed(named(5, null, 0), { trackId: 5 })).toBe(true);
    expect(isFollowed(named(5, "joel", 0), { trackId: 5 })).toBe(false);
    expect(isFollowed(named(5, null, 0), null)).toBe(false);
  });

  it("draws their recent path, broken where they were off the map", () => {
    const path = followPath(frames, { playerId: "rory" }, 12.7);
    expect(path).toHaveLength(2);
    expect(path[0]!.map((p) => p[0])).toEqual([0, 1, 2, 3]);
    expect(path[1]!.at(-1)![0]).toBeCloseTo(22);
  });

  it("keeps only the last few seconds", () => {
    const path = followPath(frames, { playerId: "rory" }, 12.7, 1);
    expect(path).toHaveLength(1);
    expect(path[0]![0]![0]).toBe(20);
  });
});

describe("throws on the field", () => {
  const frames = [0, 1, 2, 3, 4].map((t) => frame(t, []));
  const flight = (id: number, from: number, to: number, x0: number, x1: number, receiver: number | null = null) => ({
    flight_id: id,
    first_t: from,
    last_t: to,
    points: [
      { t: from, xy: [x0, 0.2] as const },
      { t: (from + to) / 2, xy: [(x0 + x1) / 2, 0.25] as const },
      { t: to, xy: [x1, 0.2] as const },
    ],
    receiver_track_id: receiver,
    thrower_track_id: null,
  });

  it("measures each flight on the field from its first point to its last", () => {
    const out = throwsOnField([flight(1, 1, 2, 0.1, 0.4)], frames, frames.map(() => mapping), field);
    expect(out).toEqual([{ flightId: 1, m: 30, from: [10, 20], to: [40, 20], nearLanding: null }]);
  });

  it("leaves out flights running past the frames, and moments with no mapping", () => {
    expect(throwsOnField([flight(1, 3, 6, 0.1, 0.4)], frames, frames.map(() => mapping), field)).toEqual([]);
    expect(throwsOnField([flight(1, 1, 2, 0.1, 0.4)], frames, frames.map(() => null), field)).toEqual([]);
  });

  it("takes the catch at the receiver's feet, which are on the ground, rather than the disc in the air", () => {
    const withReceiver = [0, 1, 2, 3, 4].map((t) => frame(t, [[7, 42, 24]]));
    const [out] = throwsOnField([flight(1, 1, 2, 0.1, 0.4, 7)], withReceiver, withReceiver.map(() => mapping), field);
    expect(out!.to[0]).toBeCloseTo(42);
    expect(out!.to[1]).toBeCloseTo(24);
  });

  it("counts who stands near where a long throw lands when it is thrown", () => {
    // Four people near the thrower at 10 m, two waiting near 85 m: a third of them near the landing.
    const people: [number, number, number][] = [[1, 8, 10], [2, 10, 20], [3, 12, 5], [4, 14, 30], [5, 80, 15], [6, 88, 25]];
    const lined = [0, 1, 2, 3, 4].map((t) => frame(t, people));
    const [long] = throwsOnField([flight(1, 1, 2, 0.1, 0.85)], lined, lined.map(() => mapping), field);
    expect(long!.nearLanding).toBeCloseTo(2 / 6);
    const [short] = throwsOnField([flight(2, 1, 2, 0.1, 0.3)], lined, lined.map(() => mapping), field);
    expect(short!.nearLanding).toBeNull();
  });
});

describe("zones", () => {
  const at = (x: number, y: number) => ({ at: [x, y] as [number, number] });
  const size = { length: 100, width: 37 };

  it("splits the field halfway between two players", () => {
    const [a, b] = zones([at(20, 10), at(60, 10)], size);
    expect(hullArea(a!.shape)).toBeCloseTo(40 * 37);
    expect(hullArea(b!.shape)).toBeCloseTo(60 * 37);
  });

  it("covers the whole field once, and agrees with the space control numbers", () => {
    const players = [[10, 5], [35, 30], [50, 18], [72, 8], [90, 33]].map(([x, y], k) => ({ ...at(x!, y!), team: k % 2 ? ("B" as const) : ("A" as const) }));
    const cells = zones(players, size);
    const area = (team: string) => cells.filter((c) => c.player.team === team).reduce((s, c) => s + hullArea(c.shape), 0);
    expect(area("A") + area("B")).toBeCloseTo(3700);
    expect(area("A") / 3700).toBeCloseTo(spaceControl(field, players)!.A, 1);
  });

  it("uses exact areas for the live shares and only counts coincident positions once", () => {
    const a = { ...at(20, 10), team: "A" as const };
    const b = { ...at(61, 10), team: "B" as const };
    expect(zoneShares(zones([a, b, { ...a }], size))).toEqual({ A: .405, B: .595 });
    expect(zoneShares(zones([b], size))).toBeNull();
    expect(zoneShares([])).toBeNull();
  });

  it("reads width across and depth downfield, clipping the sideline and leaving unknown shirts out", () => {
    const players = [{ ...at(20, -1), team: "A" as const }, { ...at(44, 16), team: "A" as const }, { ...at(75, 22), team: null }];
    expect(teamShape(players, "A", size)).toEqual({ width: 16, depth: 24 });
    expect(teamShape(players, "B", size)).toBeNull();
    expect(teamShape(players.slice(1), "A", size)).toBeNull();
  });

  it("gives one player the whole field, and nobody none", () => {
    expect(hullArea(zones([at(5, 5)], size)[0]!.shape)).toBeCloseTo(3700);
    expect(zones([], size)).toEqual([]);
  });
});
