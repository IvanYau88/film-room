import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { FIELDS, type FrameMapping } from "./field";
import { inPlayByFrame, MAX_ON_FIELD, type InPlayOptions } from "./in-play";
import type { TrackingFrame } from "./schema";

// Invariants of who is in play (docs/invariants.md), checked on generated films: a crowd of up to 30 people,
// on the field, on the lines and off it, frames with and without a mapping, hidden, named and shirted tracks.

const FIELD = FIELDS.wfdf;
/** Frame (0..1) to metres with 10 m of margin round the 100 x 37 m field, so people can stand off it. */
const MAP: FrameMapping = { homography: [120, 0, -10, 0, 57, -10, 0, 0, 1], anchorId: "a", carrySec: 0 };
const UNKNOWN_FIELD: FrameMapping = { ...MAP, anchorId: "unknown" };
const fieldFor = (m: FrameMapping) => (m.anchorId === "a" ? FIELD : null);
const W = 0.004;
const H = 0.02;

/** A box whose feet are at (x, y) metres. */
const det = (trackId: number, x: number, y: number) => ({
  track_id: trackId,
  box: [(x + 10) / 120 - W / 2, (y + 10) / 57 - H, W, H] as [number, number, number, number],
  conf: 0.9,
});

const team = fc.constantFrom<string | null>("A", "B", null);

const crowd = fc
  .record({
    // Mostly 15 fps, now and then a gap of up to 4 s (frames with nobody stored are left out).
    gapsMs: fc.array(fc.oneof({ weight: 30, arbitrary: fc.constant(67) }, fc.integer({ min: 1, max: 4000 })), { minLength: 1, maxLength: 120, size: "max" }),
    people: fc.array(
      fc.record({
        // Decimetres and percentages: doubles would crowd everyone onto the ends of the range.
        x: fc.integer({ min: -90, max: 1090 }).map((v) => v / 10),
        y: fc.integer({ min: -90, max: 460 }).map((v) => v / 10),
        vx: fc.integer({ min: -20, max: 20 }).map((v) => v / 10),
        seen: fc.integer({ min: 30, max: 100 }).map((v) => v / 100),
        team,
      }),
      { minLength: 1, maxLength: 30, size: "max" },
    ),
    seenDraws: fc.array(fc.integer({ min: 0, max: 99 }).map((v) => v / 100), { minLength: 3600, maxLength: 3600 }),
    // Mapped or not in stretches of 15 frames, as anchors reach whole stretches of a shot.
    mapping: fc.array(fc.constantFrom<"map" | "none" | "unknown">("map", "map", "map", "map", "none", "unknown"), { minLength: 8, maxLength: 8 }),
    hidden: fc.array(fc.boolean(), { minLength: 30, maxLength: 30 }),
    named: fc.array(fc.boolean(), { minLength: 30, maxLength: 30 }),
    cutPicks: fc.uniqueArray(fc.nat({ max: 119 }), { maxLength: 3 }),
    shuffle: fc.nat(),
  })
  .map(({ gapsMs, people, seenDraws, mapping, hidden, named, cutPicks, shuffle }) => {
    let ms = 0;
    const frames: TrackingFrame[] = gapsMs.map((g, k) => {
      ms += g;
      const t = ms / 1000;
      const dets = people.flatMap((p, id) =>
        seenDraws[(k * 30 + id) % seenDraws.length]! <= p.seen ? [det(id + 1, Math.min(115, Math.max(-12, p.x + p.vx * t)), p.y)] : [],
      );
      // Detections come in no particular order.
      const r = (shuffle + k) % Math.max(1, dets.length);
      return { i: k, t, dets: [...dets.slice(r), ...dets.slice(0, r)] };
    });
    const mappings = frames.map((_, k) => ({ map: MAP, none: null, unknown: UNKNOWN_FIELD })[mapping[Math.floor(k / 15)]!]);
    const ids = people.map((_, k) => k + 1);
    return {
      frames,
      mappings,
      hidden: new Set(ids.filter((id) => hidden[id - 1])),
      named: new Set(ids.filter((id) => named[id - 1])),
      teams: new Map(people.map((p, k) => [k + 1, p.team])),
      sceneCuts: cutPicks.filter((k) => k < frames.length).map((k) => frames[k]!.t),
    };
  });

const sides = (set: ReadonlySet<number>, teams: ReadonlyMap<number, string | null>) => {
  const count = new Map<string, number>();
  for (const id of set) {
    const t = teams.get(id);
    if (t) count.set(t, (count.get(t) ?? 0) + 1);
  }
  return count;
};

describe("inPlayByFrame", () => {
  it("answers every frame, null exactly where the frame has no mapping or no known field", () => {
    fc.assert(
      fc.property(crowd, ({ frames, mappings }) => {
        const out = inPlayByFrame(frames, mappings, fieldFor);
        expect(out).toHaveLength(frames.length);
        out.forEach((set, k) => expect(set === null).toBe(mappings[k] === null || fieldFor(mappings[k]!) === null));
      }),
      { numRuns: 150 },
    );
  });

  it("puts in play only people detected in that frame, never a hidden track, and at most the cap", () => {
    fc.assert(
      fc.property(crowd, fc.constantFrom(2, 4, 8, 14), fc.boolean(), (c, maxOnField, withTeams) => {
        const opts: InPlayOptions = { hidden: c.hidden, named: c.named, sceneCuts: c.sceneCuts, maxOnField, ...(withTeams ? { teams: c.teams } : {}) };
        const out = inPlayByFrame(c.frames, c.mappings, fieldFor, opts);
        out.forEach((set, k) => {
          if (!set) return;
          const here = new Set(c.frames[k]!.dets.map((d) => d.track_id));
          for (const id of set) {
            expect(here.has(id)).toBe(true);
            expect(c.hidden.has(id)).toBe(false);
          }
          expect(set.size).toBeLessThanOrEqual(maxOnField);
        });
      }),
      { numRuns: 150 },
    );
  });

  it("only trims when over the cap: named players first, and each side to half the places when shirts are known", () => {
    fc.assert(
      fc.property(crowd, fc.constantFrom(2, 4, 8, 14), fc.boolean(), (c, maxOnField, withTeams) => {
        const base: InPlayOptions = { hidden: c.hidden, named: c.named, sceneCuts: c.sceneCuts, ...(withTeams ? { teams: c.teams } : {}) };
        const all = inPlayByFrame(c.frames, c.mappings, fieldFor, { ...base, maxOnField: Infinity });
        const capped = inPlayByFrame(c.frames, c.mappings, fieldFor, { ...base, maxOnField });
        capped.forEach((set, k) => {
          const every = all[k];
          if (!set || !every) return expect(set).toBe(every);
          for (const id of set) expect(every.has(id)).toBe(true);
          if (every.size <= maxOnField) return expect([...set].sort()).toEqual([...every].sort());
          if (!withTeams) {
            const namedIn = [...every].filter((id) => c.named.has(id)).length;
            expect([...set].filter((id) => c.named.has(id)).length).toBe(Math.min(maxOnField, namedIn));
          } else {
            for (const n of sides(set, c.teams).values()) expect(n).toBeLessThanOrEqual(maxOnField / 2);
          }
        });
      }),
      { numRuns: 150 },
    );
  });

  it("does not depend on the order of the detections in a frame", () => {
    fc.assert(
      fc.property(crowd, ({ frames, mappings, hidden, named, teams, sceneCuts }) => {
        const opts = { hidden, named, teams, sceneCuts };
        const reversed = frames.map((f) => ({ ...f, dets: [...f.dets].reverse() }));
        const a = inPlayByFrame(frames, mappings, fieldFor, opts).map((s) => (s ? [...s].sort() : null));
        const b = inPlayByFrame(reversed, mappings, fieldFor, opts).map((s) => (s ? [...s].sort() : null));
        expect(b).toEqual(a);
      }),
      { numRuns: 100 },
    );
  });

  // COUNTEREXAMPLE. The module promises "at most MAX_ON_FIELD people in play at once (7 a side)", but seven a
  // side is applied only when more than MAX_ON_FIELD are in play in all: with shirts known, 8 of one team deep
  // inside the field and none of the other are all in play. Minimal: 8 tracks of team A standing 10 m inside
  // the lines for 2 s, nobody else. On film: a line change with the other team out of the picture, a shirt read
  // as the wrong colour while one of the other side is not detected, or one person tracked twice; spacing,
  // field control and "open" (`field-metrics.ts`) are then read with 8 or more on one side, while the same 8
  // next to a full other side are cut to 7.
  it.fails("never has more than seven of one team in play when shirts are known", () => {
    const frames: TrackingFrame[] = Array.from({ length: 31 }, (_, k) => ({
      i: k,
      t: k / 15,
      dets: Array.from({ length: 8 }, (_, p) => det(p + 1, 20 + 8 * p, 18)),
    }));
    const teams = new Map(Array.from({ length: 8 }, (_, p) => [p + 1, "A"]));
    const out = inPlayByFrame(frames, frames.map(() => MAP), fieldFor, { teams });
    for (const set of out) for (const n of sides(set!, teams).values()) expect(n).toBeLessThanOrEqual(MAX_ON_FIELD / 2);
  });
});
