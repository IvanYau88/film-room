import { describe, expect, it } from "vitest";
import type { TrackLabel } from "./labels";
import type { TrackingDiscFlight } from "./schema";
import { discAt, resolveThrows, throwDraft, throwerAlternatives, throwStatus } from "./throws";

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
  ["joel", "Joel"],
  ["rory", "Rory"],
]);

describe("resolveThrows", () => {
  const labels = [label(12, "joel", 0, 20), label(9, "rory", 6, 20), label(9, "nolan", 0, 6)];

  it("moves flights to YouTube time and names the ends from labels at the release and the catch", () => {
    const [a, b] = resolveThrows([flight(2, 10, 11, 9, null), flight(1, 5.9, 7.3, 12, 9)], 899.13, labels);
    expect(a!.flightId).toBe(1);
    expect(a!.startSec).toBeCloseTo(905.03);
    expect(a!.points[1]).toEqual({ t: expect.closeTo(905.73), xy: [0.4, 0.45], interp: true });
    expect(a!.thrower).toEqual({ trackId: 12, playerId: "joel" });
    // Track 9 was Nolan until 6 s and Rory after: the catch at 7.3 s is Rory's.
    expect(a!.receiver).toEqual({ trackId: 9, playerId: "rory" });
    expect(b!.receiver).toEqual({ trackId: null, playerId: null });
  });

  it("leaves hidden tracks out of the candidates, the thrower and the receiver", () => {
    const f = {
      ...flight(1, 5.9, 7.3, 12, 9),
      thrower_candidates: [
        { track_id: 12, p: 0.6 },
        { track_id: 30, p: 0.3 },
      ],
    } as TrackingDiscFlight;
    const [shown] = resolveThrows([f], 0, labels);
    expect(shown!.throwerCandidates.map((c) => c.trackId)).toEqual([12, 30]);
    const [t] = resolveThrows([f], 0, labels, {}, [12, 9]);
    expect(t!.throwerCandidates.map((c) => c.trackId)).toEqual([30]);
    expect(t!.thrower).toEqual({ trackId: null, playerId: null });
    expect(t!.receiver).toEqual({ trackId: null, playerId: null });
    expect(throwerAlternatives(t!).map((c) => c.trackId)).toEqual([30]);
    const named = resolveThrows([f], 0, [label(30, "joel", 0, 20), label(31, "rory", 0, 20)], {}, [12]);
    expect(throwDraft({ ...named[0]!, receiver: { trackId: 31, playerId: "rory" } }, names)).toBeNull();
    const [chosen] = resolveThrows([f], 0, labels, { "1": 30 }, [12, 9]);
    expect(chosen!.thrower).toEqual({ trackId: 30, playerId: null });
    expect(chosen!.throwerPicked).toBe(true);
    // A pick of a track that has since been hidden is no longer one of the candidates.
    expect(resolveThrows([f], 0, labels, { "1": 12 }, [12])[0]!.throwerPicked).toBe(false);
  });

  it("drafts only throws between named players, with context around them", () => {
    const [named, half] = resolveThrows([flight(1, 5.9, 7.3, 12, 9), flight(2, 10, 11, 12, 30)], 899.13, labels);
    expect(throwDraft(named!, names)).toEqual({
      flightId: 1,
      startSec: expect.closeTo(903.03),
      endSec: expect.closeTo(907.93),
      note: "Joel to Rory",
      playerIds: ["joel", "rory"],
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
    // The tracked file runs past the video's end: nothing to draft, whoever is named.
    expect(throwStatus(a!, names, new Set(), 5)).toBe("outside");
    expect(throwDraft(a!, names, 5)).toBeNull();
    expect(throwStatus(a!, names, new Set(), 6)).toBe("ready");
  });
});

describe("receiver picks", () => {
  const labels = [label(12, "joel", 0, 20), label(9, "nolan", 0, 20)];

  it("replace the tracker's receiver with the coach's player, whatever track it named", () => {
    const [t] = resolveThrows([flight(1, 5.9, 7.3, 12, 9)], 0, labels, {}, [], { "1": "rory" });
    expect(t!.receiver).toEqual({ trackId: null, playerId: "rory" });
    expect(t!).toMatchObject({ receiverPicked: true, incomplete: false });
    expect(throwDraft(t!, names)!.note).toBe("Joel to Rory");
    // No receiver track at all: the coach's pick still counts, so it is not "no players".
    const [lost] = resolveThrows([flight(2, 1, 2, null, null)], 0, labels, {}, [], { "2": "rory" });
    expect(throwStatus(lost!, names, new Set())).toBe("needs-names");
  });

  it("mark a throw incomplete, drafted as the thrower's alone", () => {
    const [t] = resolveThrows([flight(1, 5.9, 7.3, 12, 9)], 0, labels, {}, [], { "1": null });
    expect(t!).toMatchObject({ incomplete: true, receiverPicked: true, receiver: { trackId: null, playerId: null } });
    expect(throwDraft(t!, names)).toMatchObject({ note: "Throw by Joel, incomplete", playerIds: ["joel"] });
    expect(throwStatus(t!, names, new Set())).toBe("ready");
    // The thrower still needs a name.
    const [unnamed] = resolveThrows([flight(1, 5.9, 7.3, 30, 9)], 0, labels, {}, [], { "1": null });
    expect(throwDraft(unnamed!, names)).toBeNull();
  });

  it("offer the next throw's named thrower as the receiver when it comes soon after", () => {
    const labelled = [label(12, "joel", 0, 30), label(9, "nolan", 0, 30), label(14, "rory", 0, 30)];
    const [first, second, third] = resolveThrows(
      [flight(1, 5.9, 7.3, 12, 9), flight(2, 10, 11, 14, 9), flight(3, 30, 31, 12, 9)],
      0,
      labelled,
    );
    // Rory threw 2.7 s after the first flight ended: he caught it, whatever box the tracker named.
    expect(first!.nextThrower).toBe("rory");
    // The third throw is 19 s later: too long to say.
    expect(second!.nextThrower).toBeNull();
    expect(third!.nextThrower).toBeNull();
    // An unnamed next thrower offers nothing.
    expect(resolveThrows([flight(1, 5.9, 7.3, 12, 9), flight(2, 10, 11, 40, 9)], 0, labelled)[0]!.nextThrower).toBeNull();
  });

  it("leave the tracker's guess when there is none for the flight", () => {
    const [t] = resolveThrows([flight(1, 5.9, 7.3, 12, 9)], 0, labels, {}, [], { "2": "rory" });
    expect(t!).toMatchObject({ receiver: { trackId: 9, playerId: "nolan" }, receiverPicked: false, incomplete: false });
  });
});

/** The 15:05 throw as the tracker now reports it: the marker (12) next to the thrower (14), neither sure. */
const ranked = (...p: Array<[number, number]>): TrackingDiscFlight => ({
  ...flight(1, 5.9, 7.3, p[0]![0], 9),
  release: { t: 5.47, xy: [0.27, 0.38] },
  thrower_candidates: p.map(([track_id, prob]) => ({ track_id, p: prob })),
});

describe("thrower candidates", () => {
  const labels = [label(14, "joel", 0, 20), label(12, "rory", 0, 20)];
  const f = () => ranked([14, 0.43], [12, 0.29], [4, 0.22]);

  it("keep the tracker's order, name each track as of the release, and lead with the tracker's first", () => {
    const [t] = resolveThrows([f()], 899.13, labels);
    expect(t!.thrower).toEqual({ trackId: 14, playerId: "joel" });
    expect(t!.throwerPicked).toBe(false);
    expect(t!.throwerCandidates).toEqual([
      { trackId: 14, p: 0.43, playerId: "joel" },
      { trackId: 12, p: 0.29, playerId: "rory" },
      { trackId: 4, p: 0.22, playerId: null },
    ]);
    expect(t!.releaseSec).toBeCloseTo(904.6);
    // Judged at the release, not the first disc point: track 14 is Joel only until 5.6 s.
    const [early] = resolveThrows([f()], 0, [label(14, "joel", 0, 5.6), label(14, "nolan", 5.6, 20)]);
    expect(early!.thrower.playerId).toBe("joel");
  });

  it("let the coach pick another candidate, but never a track the tracker did not offer", () => {
    const [t] = resolveThrows([f()], 899.13, labels, { "1": 12 });
    expect(t!.thrower).toEqual({ trackId: 12, playerId: "rory" });
    expect(t!.throwerPicked).toBe(true);
    expect(t!.throwerCandidates.map((c) => c.trackId)).toEqual([14, 12, 4]);
    expect(resolveThrows([f()], 0, labels, { "1": 77 })[0]!.thrower.trackId).toBe(14);
    expect(resolveThrows([f()], 0, labels, { "2": 12 })[0]!.thrower.trackId).toBe(14);
  });

  it("drafts a clip with the coach's thrower", () => {
    const all = [...labels, label(9, "nolan", 0, 20)];
    const draftNames = new Map([["rory", "Rory"], ["joel", "Joel"], ["nolan", "Nolan"]]);
    const [asTracked] = resolveThrows([f()], 899.13, all);
    expect(throwDraft(asTracked!, draftNames)).toMatchObject({ note: "Joel to Nolan" });
    const [asPicked] = resolveThrows([f()], 899.13, all, { "1": 12 });
    expect(throwDraft(asPicked!, draftNames)).toMatchObject({ note: "Rory to Nolan", playerIds: ["rory", "nolan"] });
  });

  it("always offer the others, however sure the tracker is", () => {
    const [unsure] = resolveThrows([f()], 0, labels);
    expect(throwerAlternatives(unsure!).map((c) => c.trackId)).toEqual([12, 4]);
    const [sure] = resolveThrows([ranked([14, 0.95], [12, 0.03])], 0, labels);
    expect(sure!.thrower.trackId).toBe(14);
    expect(throwerAlternatives(sure!).map((c) => c.trackId)).toEqual([12]);
    const [pickedSure] = resolveThrows([ranked([14, 0.95], [12, 0.03])], 0, labels, { "1": 12 });
    expect(throwerAlternatives(pickedSure!).map((c) => c.trackId)).toEqual([14]);
    const [alone] = resolveThrows([ranked([14, 0.6])], 0, labels);
    expect(throwerAlternatives(alone!)).toEqual([]);
  });

  it("change nothing for runs from before the tracker ranked throwers", () => {
    const [t] = resolveThrows([flight(1, 5.9, 7.3, 12, 9)], 899.13, [label(12, "joel", 0, 20)], { "1": 12 });
    expect(t).toMatchObject({ thrower: { trackId: 12, playerId: "joel" }, throwerCandidates: [], throwerPicked: false, releaseSec: null });
    expect(throwerAlternatives(t!)).toEqual([]);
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

  it("ignores flights with empty points", () => {
    const empty = resolveThrows([{ ...flight(2, 10, 12, 1, 2), points: [] }], 0, []);
    expect(discAt(empty, 11)).toBeNull();
  });
});

describe("nextThrower with releaseSec", () => {
  it("uses releaseSec when available to check NEXT_THROW_MAX_SEC", () => {
    const labels = [label(12, "joel", 0, 30), label(9, "nolan", 0, 30)];
    const first = flight(1, 1, 2, 12, 9);
    // Next flight starts at 10.2s (> 8s after 2s), but its release was at 9.8s (<= 8s after 2s).
    const second: TrackingDiscFlight = {
      ...flight(2, 10.2, 11.5, 9, 12),
      release: { t: 9.8, xy: [0.2, 0.5] },
    };
    const [a] = resolveThrows([first, second], 0, labels);
    expect(a!.nextThrower).toBe("nolan");
  });

  it("leaves nextThrower null on throws marked incomplete", () => {
    const labels = [label(12, "joel", 0, 30), label(9, "nolan", 0, 30)];
    const [a] = resolveThrows([flight(1, 1, 2, 12, 9), flight(2, 4, 5, 9, 12)], 0, labels, {}, [], { "1": null });
    expect(a!.incomplete).toBe(true);
    expect(a!.nextThrower).toBeNull();
  });
});
