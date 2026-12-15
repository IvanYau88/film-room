import { describe, expect, it } from "vitest";
import { linesFromNames, runCheck, scoreThrows, scoreTime, shotIndex, type CheckThrow } from "./check";
import type { Box, TrackEnds, TrackLabel } from "./labels";
import { DEFAULT_LINKS } from "./links";

const ASPECT = 16 / 9;
const box = (cx: number, cy: number, h = 0.1): Box => [cx - h / 3 / ASPECT, cy - h / 2, h / 3 / ASPECT, h];
const track = (trackId: number, firstT: number, lastT: number, cx: number, cy: number): TrackEnds => ({
  trackId,
  firstT,
  lastT,
  firstBox: box(cx, cy),
  lastBox: box(cx, cy),
  lastVel: [0, 0],
  team: null,
});
const label = (trackId: number, playerId: string, startT: number, endT: number): TrackLabel => ({
  id: `l${trackId}-${startT}`,
  trackId,
  playerId,
  startT,
  endT,
});

describe("scoreTime", () => {
  it("counts right and wrong player-seconds", () => {
    const truth = [label(1, "ana", 0, 10), label(2, "bo", 0, 10)];
    // Track 1 right; track 2 named Ana, wrong.
    const s = scoreTime(truth, [label(1, "ana", 0, 10), label(2, "ana", 0, 10)]);
    expect(s).toEqual({ truthSec: 20, rightSec: 10, namedSec: 20, wrongSec: 10 });
  });

  it("counts a whole-track name past a swap as wrong after it", () => {
    const truth = [label(1, "ana", 0, 6), label(1, "bo", 6, 10)];
    const s = scoreTime(truth, [label(1, "ana", 0, 10)]);
    expect(s.rightSec).toBe(6);
    expect(s.wrongSec).toBe(4);
  });
});

describe("scoreThrows", () => {
  const th = (over: Partial<CheckThrow>): CheckThrow => ({
    flightId: 1,
    releaseT: 5,
    catchT: 7,
    throwerTrack: 1,
    receiverTrack: 2,
    thrower: "ana",
    receiver: "bo",
    throwerPicked: false,
    receiverPicked: false,
    ...over,
  });
  it("reads each end from the names on the tracker's tracks", () => {
    const given = [label(1, "ana", 0, 10), label(2, "bo", 0, 10)];
    const s = scoreThrows([th({}), th({ flightId: 2, throwerTrack: 2, throwerPicked: true })], given);
    expect(s.thrower).toEqual({ right: 1, of: 2 });
    expect(s.receiver).toEqual({ right: 2, of: 2 });
    expect(s.picked).toEqual({ right: 0, of: 1 });
  });
});

describe("runCheck", () => {
  // Two players, far apart, each broken into three tracks on the same spot, plus a stranger.
  const tracks = [
    track(1, 0, 10, 0.2, 0.5),
    track(2, 10.5, 20, 0.2, 0.5),
    track(3, 20.5, 30, 0.2, 0.5),
    track(4, 0, 10, 0.8, 0.5),
    track(5, 10.5, 20, 0.8, 0.5),
    track(6, 20.5, 30, 0.8, 0.5),
    track(7, 0, 30, 0.5, 0.1),
  ];
  const truth = tracks.filter((t) => t.trackId <= 6).map((t) => label(t.trackId, t.trackId <= 3 ? "ana" : "bo", t.firstT, t.lastT));
  const run = (budget: number) => runCheck(tracks, truth, [], ASPECT, [], DEFAULT_LINKS, { budget, setMinLogOdds: null });

  it("names everything with no budget, and never names someone the coach did not", () => {
    const s = run(Infinity);
    expect(s.points).toBe(1);
    expect(s.rightSec).toBeCloseTo(s.truthSec);
    expect(s.wrongSec).toBeCloseTo(0);
    // Two by hand (2 clicks each), then the breaks accepted.
    expect(s.handClicks).toBe(4);
  });

  // The same, with looks: Ana's pieces alike, Bo's alike, the stranger unlike both.
  const lookOf = (id: number) => (id <= 3 ? [0, 0, 0, 0] : id <= 6 ? [3, 0, 0, 0] : [0, 3, 0, 0]);
  const looked = tracks.map((t) => ({ ...t, look: lookOf(t.trackId), firstLook: lookOf(t.trackId), lastLook: lookOf(t.trackId) }));

  it("accepts the point's suggestions together with Yes to all", () => {
    const opts = { budget: Infinity, setMinLogOdds: null };
    const one = runCheck(looked, truth, [], ASPECT, [], DEFAULT_LINKS, opts);
    const all = runCheck(looked, truth, [], ASPECT, [], DEFAULT_LINKS, { ...opts, suggestBatch: true });
    expect(all.suggestClicks).toBeLessThan(one.suggestClicks);
    expect(all.rightSec).toBeCloseTo(all.truthSec);
    expect(all.wrongSec).toBeCloseTo(0);
  });

  it("leaves a track whose ends look like two people out of Yes to all", () => {
    const drifting = looked.map((t) => (t.trackId === 2 ? { ...t, lastLook: [0, 0, 9, 0] } : t));
    const opts = { budget: Infinity, setMinLogOdds: null, suggestBatch: true };
    const all = runCheck(drifting, truth, [], ASPECT, [], DEFAULT_LINKS, opts);
    const guarded = runCheck(drifting, truth, [], ASPECT, [], DEFAULT_LINKS, { ...opts, driftGuard: 1 });
    expect(guarded.suggestClicks).toBeGreaterThan(all.suggestClicks);
    expect(guarded.rightSec).toBeCloseTo(guarded.truthSec);
  });

  it("charges a skip for each track Name players offers that the coach would not name", () => {
    const s = runCheck(tracks, truth, [], ASPECT, [], DEFAULT_LINKS, { budget: Infinity, setMinLogOdds: null, handPick: "queue" });
    expect(s.rightSec).toBeCloseTo(s.truthSec);
    expect(s.wrongSec).toBeCloseTo(0);
    // The stranger (the longest track) skipped, then Ana and Bo from the roster, two clicks each.
    expect(s.handClicks).toBe(5);
  });

  it("stops at the budget", () => {
    const s = run(2);
    expect(s.clicks).toBeLessThanOrEqual(2);
    expect(s.rightSec).toBeLessThan(s.truthSec);
    expect(s.rightSec).toBeGreaterThan(0);
  });

  it("leaves hidden tracks out of the answer key", () => {
    const s = runCheck(tracks, truth, [], ASPECT, [], DEFAULT_LINKS, { budget: Infinity, setMinLogOdds: null, hidden: new Set([6]) });
    expect(s.truthSec).toBeCloseTo(58 - 9.5);
  });

  it("uses the numbers in Name everyone here when the coach starts with it", () => {
    // Nobody is named yet and nobody looks like anyone: only the numbers can name them.
    const numbered = tracks.map((t) => (t.trackId <= 3 ? { ...t, jersey: { "24": 6 } } : t.trackId <= 6 ? { ...t, jersey: { "10": 6 } } : t));
    const roster = [
      { id: "ana", team: "BBQ", number: "24" },
      { id: "bo", team: "BBQ", number: "10" },
    ];
    const opts = { budget: 2, setMinLogOdds: 0, roster, numberLogOdds: 4, order: "set-first" as const };
    const s = runCheck(numbered, truth, [], ASPECT, [], DEFAULT_LINKS, opts);
    const without = runCheck(numbered, truth, [], ASPECT, [], DEFAULT_LINKS, { ...opts, numberLogOdds: null });
    expect(s.setClicks).toBeGreaterThan(0);
    expect(s.rightSec).toBeGreaterThan(without.rightSec);
    expect(s.wrongSec).toBeCloseTo(0);
  });

  it("scores the field only when off-field tracks are known, and keeps them out of sets", () => {
    const numbered = tracks.map((t) => (t.trackId <= 3 ? { ...t, jersey: { "24": 6 } } : t.trackId <= 6 ? { ...t, jersey: { "10": 6 } } : t));
    const roster = [
      { id: "ana", team: "BBQ", number: "24" },
      { id: "bo", team: "BBQ", number: "10" },
    ];
    const opts = { budget: 2, setMinLogOdds: 0, roster, numberLogOdds: 4, order: "set-first" as const, offField: new Set([4, 5, 6]) };
    const s = runCheck(numbered, truth, [], ASPECT, [], DEFAULT_LINKS, opts);
    // Bo's tracks are off the field: out of the on-field answer key and never in a set.
    expect(s.onField!.truthSec).toBeCloseTo(29);
    expect(s.onField!.rightSec).toBeGreaterThan(0);
    // Nothing off the field was named: every right second is on it.
    expect(s.rightSec).toBeCloseTo(s.onField!.rightSec);
    const kept = runCheck(numbered, truth, [], ASPECT, [], DEFAULT_LINKS, { ...opts, setsSkipOffField: false });
    expect(kept.rightSec).toBeGreaterThan(s.rightSec);
    expect(runCheck(numbered, truth, [], ASPECT, [], DEFAULT_LINKS, { ...opts, offField: undefined }).onField).toBeNull();
  });

  it("offers only the players who were there", () => {
    // Ana's tracks misread as 7, the number of Cy, who was not at this practice.
    const numbered = tracks.map((t) => (t.trackId <= 3 ? { ...t, jersey: { "7": 6 } } : t.trackId <= 6 ? { ...t, jersey: { "10": 6 } } : t));
    const roster = [
      { id: "ana", team: "BBQ", number: "24" },
      { id: "bo", team: "BBQ", number: "10" },
      { id: "cy", team: "BBQ", number: "7" },
    ];
    const opts = { budget: Infinity, setMinLogOdds: 0, roster, numberLogOdds: 4, order: "set-first" as const };
    const everyone = runCheck(numbered, truth, [], ASPECT, [], DEFAULT_LINKS, opts);
    const there = runCheck(numbered, truth, [], ASPECT, [], DEFAULT_LINKS, { ...opts, present: new Set(["ana", "bo"]) });
    // Cy is proposed for Ana and turned down, which costs a click; with the attendance Cy is never offered.
    expect(there.clicks).toBeLessThan(everyone.clicks);
    expect(there.rightSec).toBeCloseTo(there.truthSec);
    expect(there.wrongSec).toBeCloseTo(0);
  });

  it("asks Only these players this point once a moment is all named, and the coach says Yes only when nobody else played", () => {
    const two = [track(1, 0, 10, 0.2, 0.5), track(2, 10.5, 20, 0.2, 0.5), track(4, 0, 10, 0.8, 0.5), track(5, 10.5, 20, 0.8, 0.5)];
    const names = two.map((t) => label(t.trackId, t.trackId <= 2 ? "ana" : "bo", t.firstT, t.lastT));
    const clicks = (tr: TrackEnds[], tl: TrackLabel[], pointPlayers: boolean) => {
      const s = runCheck(tr, tl, [], ASPECT, [], DEFAULT_LINKS, { budget: Infinity, setMinLogOdds: null, pointPlayers });
      expect(s.wrongSec).toBe(0);
      return s.clicks;
    };
    expect(clicks(two, names, true)).toBe(clicks(two, names, false) + 1);
    // Cy played the point too, after the moment the app offers: the coach turns it down, at no cost.
    const three = [...two, track(9, 12, 20, 0.5, 0.9)];
    const withCy = [...names, label(9, "cy", 12, 20)];
    expect(clicks(three, withCy, true)).toBe(clicks(three, withCy, false));
  });

  it("offers only each point's line", () => {
    // Bo plays the first point only; Ana both, looking the same in both. A cut at 15 s makes two points.
    const cut = [15];
    const [ana, bo] = [[1, 0, 0, 0], [0, 1, 0, 0]];
    const two = [{ ...track(1, 0, 10, 0.2, 0.5), look: ana }, { ...track(2, 0, 10, 0.8, 0.5), look: bo }, { ...track(3, 16, 30, 0.2, 0.5), look: ana }];
    const names = [label(1, "ana", 0, 10), label(2, "bo", 0, 10), label(3, "ana", 16, 30)];
    const lines = linesFromNames(names, cut);
    expect([...lines.get(0)!].sort()).toEqual(["ana", "bo"]);
    expect([...lines.get(1)!]).toEqual(["ana"]);
    expect(shotIndex(cut, 15)).toBe(1);
    const opts = { budget: Infinity, setMinLogOdds: null };
    const off = runCheck(two, names, cut, ASPECT, [], DEFAULT_LINKS, opts);
    const on = runCheck(two, names, cut, ASPECT, [], DEFAULT_LINKS, { ...opts, lines });
    expect(on.rightSec).toBeCloseTo(on.truthSec);
    expect(on.clicks).toBeLessThanOrEqual(off.clicks);
    // Point by point: Ana and Bo's 20 s in the first, Ana's 14 s in the second.
    expect(on.byPoint.map((p) => [p.shot, Math.round(p.truthSec), Math.round(p.rightSec)])).toEqual([
      [0, 20, 20],
      [1, 14, 14],
    ]);
    // A line that leaves Ana out of the second point: she is never offered there, so she is named by hand.
    const wrongLine = new Map([...lines, [1, new Set(["bo"])]]);
    const without = runCheck(two, names, cut, ASPECT, [], DEFAULT_LINKS, { ...opts, lines: wrongLine });
    expect(off.handClicks).toBe(4);
    expect(without.handClicks).toBe(6);
    expect(without.wrongSec).toBeCloseTo(0);
  });
});

