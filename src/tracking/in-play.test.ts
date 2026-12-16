import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { apply, feet, FIELDS, type FieldSpec, type FrameMapping, type Mat3 } from "./field";
import {
  DEEP_M,
  DEEP_SEC,
  DEEP_WINDOW_SEC,
  IN_PLAY_MARGIN_M,
  inPlayByFrame,
  insideBy,
  MAX_EXCURSION_M,
  MAX_ON_FIELD,
  OFF_FIELD_MIN_FRAMES,
  offFieldTracks,
  onlyInPlay,
  outsideBy,
  STEP_OUT_SEC,
  trackInPlay,
  type InPlayOptions,
} from "./in-play";
import type { TrackingFrame } from "./schema";

// A top-down view of a 100 x 37 m field: frame (0..1) to metres, so a point's place is easy to read.
const FIELD = FIELDS.wfdf;
const MAP: FrameMapping = { homography: [100, 0, 0, 0, 37, 0, 0, 0, 1], anchorId: "a", carrySec: 0 };
const W = 0.01;
const H = 0.04;

/** A box whose feet are at (x, y) metres on the field. */
const at = (trackId: number, x: number, y: number) => ({
  track_id: trackId,
  box: [x / 100 - W / 2, y / 37 - H, W, H] as [number, number, number, number],
  conf: 0.9,
});

/** Frames every 0.5 s; `where(t)` places each track. */
function film(seconds: number, where: (t: number) => [number, number, number][]): TrackingFrame[] {
  const out: TrackingFrame[] = [];
  for (let i = 0; i * 0.5 <= seconds; i++) {
    const t = i * 0.5;
    out.push({ i, t, dets: where(t).map(([id, x, y]) => at(id, x, y)) } as TrackingFrame);
  }
  return out;
}

const run = (frames: TrackingFrame[], opts = {}) =>
  inPlayByFrame(
    frames,
    frames.map(() => MAP),
    () => FIELD,
    opts,
  );
const playingAt = (result: (Set<number> | null)[], frames: TrackingFrame[], t: number) => result[frames.findIndex((f) => f.t === t)];

describe("outsideBy", () => {
  it("is zero inside the lines and the distance past them outside", () => {
    expect(outsideBy(FIELD, [50, 20])).toBe(0);
    expect(outsideBy(FIELD, [50, -2])).toBe(2);
    expect(outsideBy(FIELD, [103, 41])).toBeCloseTo(5);
  });
});

describe("insideBy", () => {
  it("is the distance to the nearest line inside, and negative outside", () => {
    expect(insideBy(FIELD, [50, 2])).toBe(2);
    expect(insideBy(FIELD, [99, 20])).toBe(1);
    expect(insideBy(FIELD, [50, -3])).toBe(-3);
  });
});

describe("inPlayByFrame", () => {
  it("does not count people standing on the sideline, even a little inside the paint", () => {
    // The sideline crowd, standing on the line or just inside it (a mapping is often a metre or two off).
    const frames = film(30, () => [
      [1, 50, 20],
      [2, 30, 0.5],
      [3, 60, 1.5],
      [4, 70, -0.5],
    ]);
    for (const set of run(frames)) {
      expect([...set!].sort()).toEqual([1]);
    }
  });

  it("counts a player who works the sideline but gets onto the field during the point", () => {
    // Along the line all point, except two seconds out at 10 m in, around 10 s.
    const frames = film(60, (t) => [[1, 50, t >= 10 && t <= 12 ? 10 : 1]]);
    const result = run(frames);
    expect(playingAt(result, frames, 5)?.has(1)).toBe(true);
    expect(playingAt(result, frames, 25)?.has(1)).toBe(true);
    // Long after the last time they were well inside, standing on the line again: not playing.
    expect(playingAt(result, frames, 12 + DEEP_WINDOW_SEC + 5)?.has(1)).toBe(false);
  });

  it("counts a player on the field and not someone standing just past the sideline the whole time", () => {
    const frames = film(10, () => [
      [1, 50, 20],
      [2, 50, -1],
    ]);
    const result = run(frames);
    for (const set of result) {
      expect(set?.has(1)).toBe(true);
      expect(set?.has(2)).toBe(false);
    }
  });

  it("keeps a player who steps out of bounds for a moment and comes back", () => {
    // Out to 4 m past the line from 4 s to 5.5 s, then back in.
    const frames = film(10, (t) => [[1, 50, t >= 4 && t <= 5.5 ? -4 : 5]]);
    expect(run(frames).every((s) => s?.has(1))).toBe(true);
  });

  it("drops a player who walks off and stays on the sideline", () => {
    // In until 3 s, then 1.5 m past the line for good.
    const frames = film(12, (t) => [[1, 50, t <= 3 ? 5 : -1.5]]);
    const result = run(frames);
    expect(playingAt(result, frames, 3)?.has(1)).toBe(true);
    // Just off the line, right after leaving: still walking off the point.
    expect(playingAt(result, frames, 5)?.has(1)).toBe(true);
    expect(playingAt(result, frames, 9)?.has(1)).toBe(false);
  });

  it("never counts someone far out, even briefly", () => {
    const frames = film(6, (t) => [[1, 50, t === 3 ? -20 : 5]]);
    expect(playingAt(run(frames), frames, 3)?.has(1)).toBe(false);
  });

  it("cannot judge a frame with no field mapping, and leaves hidden tracks out", () => {
    const frames = film(2, () => [
      [1, 50, 20],
      [2, 40, 20],
    ]);
    const result = inPlayByFrame(
      frames,
      frames.map((_, k) => (k === 0 ? null : MAP)),
      () => FIELD,
      { hidden: new Set([2]) },
    );
    expect(result[0]).toBeNull();
    expect(result[1]?.has(1)).toBe(true);
    expect(result[1]?.has(2)).toBe(false);
  });

  it("keeps at most 14: named players first, then whoever has been on longest this shot", () => {
    // 16 people inside; tracks 15 and 16 come on late; track 16 is named.
    const frames = film(10, (t) =>
      Array.from({ length: 16 }, (_, n) => [n + 1, 10 + n * 5, 20] as [number, number, number]).filter(([id]) => id <= 14 || t >= 8),
    );
    const result = run(frames, { named: new Set([16]) });
    const end = playingAt(result, frames, 10)!;
    expect(end.size).toBe(MAX_ON_FIELD);
    expect(end.has(16)).toBe(true);
    expect(end.has(15)).toBe(false);
  });

  it("leaves only the people in play in the frames", () => {
    const frames = film(1, () => [
      [1, 50, 20],
      [2, 50, -1],
    ]);
    const kept = onlyInPlay(frames, run(frames));
    expect(kept.every((f) => f.dets.map((d) => d.track_id).join() === "1")).toBe(true);
  });
});

describe("trackInPlay and offFieldTracks", () => {
  it("counts mapped and in-play frames per track, skipping frames that cannot be judged", () => {
    const frames = film(1, () => [
      [1, 50, 18],
      [2, 50, -5],
    ]);
    const inPlay = [new Set([1]), null, new Set([1, 2])];
    const c = trackInPlay(frames, inPlay);
    expect(c.get(1)).toEqual({ mapped: 2, inPlay: 2 });
    expect(c.get(2)).toEqual({ mapped: 2, inPlay: 1 });
  });

  it("calls a track off the field when it is mapped long enough and rarely in play", () => {
    const n = OFF_FIELD_MIN_FRAMES;
    const off = offFieldTracks(
      new Map([
        [1, { mapped: n, inPlay: 0 }], // the bench
        [2, { mapped: n, inPlay: n }], // a player
        [3, { mapped: n - 1, inPlay: 0 }], // too short to judge
        [4, { mapped: 100, inPlay: 19 }], // stepped on for a moment
        [5, { mapped: 100, inPlay: 20 }],
      ]),
    );
    expect([...off].sort()).toEqual([1, 4]);
  });

  it("finds the sideline from mapped feet", () => {
    // Track 1 plays, track 2 stands 5 m off the sideline the whole time.
    const frames = film(10, () => [
      [1, 50, 18],
      [2, 50, -5],
    ]);
    expect([...offFieldTracks(trackInPlay(frames, run(frames)))]).toEqual([2]);
  });
});

describe("two teams", () => {
  it("keeps seven a side, so our named players on the sideline never push out the other team", () => {
    const field = { ...FIELDS.wfdf };
    const identity = { homography: [field.length, 0, 0, 0, field.width, 0, 0, 0, 1] as const, anchorId: "a" };
    // Nine named players of ours and seven of theirs, all inside the lines.
    const ids = Array.from({ length: 16 }, (_, k) => k + 1);
    const frames = Array.from({ length: 60 }, (_, i) => ({
      i,
      t: i / 10,
      dets: ids.map((id) => ({ track_id: id, box: [0.1 + id * 0.04, 0.4, 0.01, 0.05] as [number, number, number, number], conf: 1 })),
    }));
    const mappings = frames.map(() => identity as never);
    const named = new Set(ids.slice(0, 9));
    const teams = new Map(ids.map((id) => [id, id <= 9 ? "A" : "B"]));
    const theirs = (set: Set<number> | null) => [...set!].filter((id) => id > 9).length;
    expect(theirs(inPlayByFrame(frames, mappings, () => field, { named })[30]!)).toBe(5);
    const split = inPlayByFrame(frames, mappings, () => field, { named, teams })[30]!;
    expect(theirs(split)).toBe(7);
    expect(split!.size).toBe(14);
  });
});

/**
 * `inPlayByFrame` as it was before feet codes, reading each box's place on the field from its mapping where the
 * codes (`FOOT`) now carry only what the rules ask of it. Kept to show the codes lose nothing: a change to the rules
 * themselves changes this copy too.
 */
function inPlayFromBoxes(
  frames: readonly TrackingFrame[],
  mappings: readonly (FrameMapping | null)[],
  fieldFor: (mapping: FrameMapping) => FieldSpec | null,
  { hidden, named, sceneCuts = [], maxOnField = MAX_ON_FIELD, teams }: InPlayOptions = {},
): (Set<number> | null)[] {
  const shotOf = (t: number) => sceneCuts.filter((c) => c <= t).length;
  const samples = new Map<number, { k: number; t: number; out: number; deep: boolean }[]>();
  const judged: boolean[] = frames.map(() => false);
  for (const [k, frame] of frames.entries()) {
    const m = mappings[k];
    const field = m ? fieldFor(m) : null;
    if (!m || !field) continue;
    judged[k] = true;
    for (const det of frame.dets) {
      if (hidden?.has(det.track_id)) continue;
      const p = apply(m.homography, feet(det.box));
      if (!p) continue;
      const list = samples.get(det.track_id) ?? [];
      list.push({ k, t: frame.t, out: outsideBy(field, p), deep: insideBy(field, p) >= DEEP_M });
      samples.set(det.track_id, list);
    }
  }
  const playing: Set<number>[] = frames.map(() => new Set());
  const playedSec = new Map<string, number>();
  for (const [trackId, list] of samples) {
    list.sort((a, b) => a.t - b.t);
    const prevIn: number[] = [];
    const nextIn: number[] = [];
    let last = -Infinity;
    for (const s of list) {
      if (s.out === 0) last = s.t;
      prevIn.push(last);
    }
    let next = Infinity;
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i]!.out === 0) next = list[i]!.t;
      nextIn[i] = next;
    }
    const deepSum: number[] = [0];
    for (const [i, s] of list.entries()) {
      const dt = i + 1 < list.length ? Math.min(list[i + 1]!.t - s.t, 1) : 0;
      deepSum.push(deepSum[i]! + (s.deep ? dt : 0));
    }
    let lo = 0;
    let hi = 0;
    for (const [i, s] of list.entries()) {
      while (list[lo]!.t < s.t - DEEP_WINDOW_SEC) lo++;
      while (hi < list.length && list[hi]!.t <= s.t + DEEP_WINDOW_SEC) hi++;
      if (deepSum[hi]! - deepSum[lo]! < DEEP_SEC) continue;
      const before = s.t - prevIn[i]!;
      const after = nextIn[i]! - s.t;
      const inPlay =
        s.out === 0 ||
        (s.out <= MAX_EXCURSION_M && before + after <= STEP_OUT_SEC) ||
        (s.out <= IN_PLAY_MARGIN_M && Math.min(before, after) <= STEP_OUT_SEC);
      if (!inPlay) continue;
      playing[s.k]!.add(trackId);
      const dt = i + 1 < list.length ? Math.min(list[i + 1]!.t - s.t, 1) : 0;
      const key = `${trackId}:${shotOf(s.t)}`;
      playedSec.set(key, (playedSec.get(key) ?? 0) + dt);
    }
  }
  return frames.map((frame, k) => {
    if (!judged[k]) return null;
    const here = playing[k]!;
    if (here.size <= maxOnField) return here;
    const shot = shotOf(frame.t);
    const rank = (id: number) => playedSec.get(`${id}:${shot}`) ?? 0;
    const ranked = [...here].sort((a, b) => Number(named?.has(b) ?? false) - Number(named?.has(a) ?? false) || rank(b) - rank(a) || a - b);
    if (!teams) return new Set(ranked.slice(0, maxOnField));
    const kept = new Map<string, number>();
    const keep = ranked.filter((id) => {
      const team = teams.get(id);
      if (!team) return false;
      const n = kept.get(team) ?? 0;
      kept.set(team, n + 1);
      return n < maxOnField / 2;
    });
    const unread = ranked.filter((id) => !teams.get(id));
    keep.push(...unread.slice(0, Math.max(0, maxOnField - keep.length)));
    return new Set(keep);
  });
}

describe("feet codes", () => {
  const frame = fc.record({
    dets: fc.array(
      fc.record({ id: fc.integer({ min: 1, max: 25 }), x: fc.double({ min: -0.2, max: 1.2, noNaN: true }), y: fc.double({ min: -0.2, max: 1.2, noNaN: true }) }),
      { maxLength: 20 },
    ),
    // "x" stands for an anchor whose field is not known: its frames are not judged.
    mapping: fc.option(fc.record({ anchor: fc.constantFrom("w", "u", "x"), scale: fc.double({ min: 0.8, max: 1.2, noNaN: true }), tilt: fc.double({ min: -0.002, max: 0.002, noNaN: true }) })),
    gap: fc.double({ min: 0.01, max: 1.5, noNaN: true }),
  });
  const ids = fc.uniqueArray(fc.integer({ min: 1, max: 25 }), { maxLength: 25 });

  it("judge who is in play exactly as the boxes and their mappings did", () => {
    fc.assert(
      fc.property(
        fc.array(frame, { maxLength: 120 }),
        fc.array(fc.double({ min: 0, max: 60, noNaN: true }), { maxLength: 2 }),
        fc.integer({ min: 2, max: 16 }),
        ids,
        ids,
        fc.array(fc.constantFrom("A", "B", null), { minLength: 25, maxLength: 25 }),
        (spec, sceneCuts, maxOnField, hidden, named, shirts) => {
          let t = 0;
          const frames: TrackingFrame[] = spec.map((f, i) => {
            t = Math.round((t + f.gap) * 1000) / 1000;
            const seen = new Set<number>();
            const dets = f.dets.filter((d) => !seen.has(d.id) && seen.add(d.id)).map((d) => ({ track_id: d.id, box: [d.x - 0.01, d.y - 0.04, 0.02, 0.04] as [number, number, number, number], conf: 0.9 }));
            return { i, t, dets };
          });
          const mappings = spec.map((f) => (f.mapping ? { homography: [100 * f.mapping.scale, 0, 0, 0, 37 * f.mapping.scale, 0, f.mapping.tilt, 0, 1] as Mat3, anchorId: f.mapping.anchor, carrySec: 0 } : null));
          const fieldFor = (m: FrameMapping) => (m.anchorId === "w" ? FIELDS.wfdf : m.anchorId === "u" ? FIELDS.usau : null);
          const noTeams = { hidden: new Set(hidden), named: new Set(named), sceneCuts, maxOnField };
          const options = { ...noTeams, teams: new Map(shirts.map((s, k) => [k + 1, s])) };
          const sets = (list: (Set<number> | null)[]) => list.map((s) => (s ? [...s] : null));
          expect(sets(inPlayByFrame(frames, mappings, fieldFor, options))).toEqual(sets(inPlayFromBoxes(frames, mappings, fieldFor, options)));
          expect(sets(inPlayByFrame(frames, mappings, fieldFor, noTeams))).toEqual(sets(inPlayFromBoxes(frames, mappings, fieldFor, noTeams)));
        },
      ),
      { numRuns: 300 },
    );
  });
});
