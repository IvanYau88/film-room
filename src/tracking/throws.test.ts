import { describe, expect, it } from "vitest";
import type { TrackLabel } from "./labels";
import type { TrackingDiscFlight } from "./schema";
import { discAt, resolveThrows, throwDraft, throwStatus } from "./throws";

const flight = (id: number, t0: number, t1: number, thrower: number | null, receiver: number | null): TrackingDiscFlight => ({
  flight_id: id,
  first_t: t0,
  last_t: t1,
  points: [
    { t: t0, xy: [0.2, 0.5] },
    { t: (t0 + t1) / 2, xy: [0.4, 0.45], interp: true },
    { t: t1, xy: [0.6, 0.5] },
  ],
  speed: 0.3,
  thrower_track_id: thrower,
  receiver_track_id: receiver,
  estimate: true,
});

const label = (trackId: number, playerId: string, startT: number, endT: number): TrackLabel => ({
  id: `${trackId}-${startT}`,
  trackId,
  playerId,
  startT,
  endT,
});

const names = new Map([
  ["josh", "Josh"],
  ["ryan", "Ryan"],
]);

describe("resolveThrows", () => {
  const labels = [label(12, "josh", 0, 20), label(9, "ryan", 6, 20), label(9, "noah", 0, 6)];

  it("moves flights to YouTube time and names the ends from labels at the release and the catch", () => {
    const [a, b] = resolveThrows([flight(2, 10, 11, 9, null), flight(1, 5.9, 7.3, 12, 9)], 899.13, labels);
    expect(a!.flightId).toBe(1);
    expect(a!.startSec).toBeCloseTo(905.03);
    expect(a!.points[1]).toEqual({ t: expect.closeTo(905.73), xy: [0.4, 0.45], interp: true });
    expect(a!.thrower).toEqual({ trackId: 12, playerId: "josh" });
    // Track 9 was Noah until 6 s and Ryan after: the catch at 7.3 s is Ryan's.
    expect(a!.receiver).toEqual({ trackId: 9, playerId: "ryan" });
    expect(b!.receiver).toEqual({ trackId: null, playerId: null });
  });

  it("drafts only throws between named players, with context around them", () => {
    const [named, half] = resolveThrows([flight(1, 5.9, 7.3, 12, 9), flight(2, 10, 11, 12, 30)], 899.13, labels);
    expect(throwDraft(named!, names)).toEqual({
      flightId: 1,
      startSec: expect.closeTo(903.03),
      endSec: expect.closeTo(907.93),
      note: "Josh to Ryan",
      playerIds: ["josh", "ryan"],
    });
    expect(throwDraft(half!, names)).toBeNull();
    expect(throwDraft(named!, names, 907)!.endSec).toBe(907);
    expect(throwDraft({ ...named!, startSec: 1 }, names)!.startSec).toBe(0);
  });

  it("reports where each throw stands", () => {
    const [a, b, c] = resolveThrows([flight(1, 5.9, 7.3, 12, 9), flight(2, 10, 11, 12, 30), flight(3, 12, 13, null, null)], 0, labels);
    expect(throwStatus(a!, names, new Set())).toBe("ready");
    expect(throwStatus(a!, names, new Set([1]))).toBe("drafted");
    expect(throwStatus(b!, names, new Set())).toBe("needs-names");
    expect(throwStatus(c!, names, new Set())).toBe("no-players");
  });
});

describe("discAt", () => {
  const throws = resolveThrows([flight(1, 10, 12, 1, 2)], 0, []);

  it("interpolates the disc and keeps a short trail, only during the flight", () => {
    const d = discAt(throws, 10.5)!;
    expect(d.xy[0]).toBeCloseTo(0.3);
    expect(d.xy[1]).toBeCloseTo(0.475);
    expect(d.trail.at(-1)).toEqual(d.xy);
    expect(d.trail.length).toBe(2);
    expect(discAt(throws, 9.9)).toBeNull();
    expect(discAt(throws, 12.1)).toBeNull();
    expect(discAt(throws, 12)!.xy).toEqual([0.6, 0.5]);
  });
});
