import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { filmName } from "@/lib/film-title";
import { apply, invert, mul, solveHomography, type FrameMapping, type Mat3, type Vec2 } from "./field";
import { fieldGaps } from "./field-gaps";
import { frameIndexAt } from "./field-live";
import { planLabel, type TrackLabel } from "./labels";
import { packOverlayFrames, unpackOverlayFrames } from "./overlay";
import type { OverlayFrame } from "./types";

// Property tests (fast-check): statements that must hold for any input, checked on hundreds of generated ones,
// for the pure logic where edge cases hide. A failure prints the smallest input that breaks the statement.

const close = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b));

/** A homography of the kind a drone frame gives: invertible, mild perspective, no flip through infinity. */
const homography = fc
  .tuple(
    fc.double({ min: 0.3, max: 3, noNaN: true }),
    fc.double({ min: -0.5, max: 0.5, noNaN: true }),
    fc.double({ min: -50, max: 50, noNaN: true }),
    fc.double({ min: -0.5, max: 0.5, noNaN: true }),
    fc.double({ min: 0.3, max: 3, noNaN: true }),
    fc.double({ min: -50, max: 50, noNaN: true }),
    fc.double({ min: -0.0005, max: 0.0005, noNaN: true }),
    fc.double({ min: -0.0005, max: 0.0005, noNaN: true }),
  )
  .map(([a, b, c, d, e, f, g, h]) => [a, b, c, d, e, f, g, h, 1] as Mat3);

const point = fc.tuple(fc.double({ min: 0, max: 1000, noNaN: true }), fc.double({ min: 0, max: 1000, noNaN: true })) as fc.Arbitrary<Vec2>;

describe("homographies", () => {
  it("a mapping followed by its inverse returns the point", () => {
    fc.assert(
      fc.property(homography, point, (H, p) => {
        const inv = invert(H);
        expect(inv).not.toBeNull();
        const q = apply(H, p);
        fc.pre(q !== null);
        const back = apply(inv!, q!)!;
        expect(close(back[0], p[0], 1e-6) && close(back[1], p[1], 1e-6)).toBe(true);
      }),
    );
  });

  it("H times its inverse is the identity", () => {
    fc.assert(
      fc.property(homography, (H) => {
        const I = mul(H, invert(H)!);
        const s = I[8];
        I.forEach((v, k) => expect(close(v / s, k % 4 === 0 ? 1 : 0, 1e-6)).toBe(true));
      }),
    );
  });

  it("solving from four corners and their images recovers the mapping", () => {
    fc.assert(
      fc.property(homography, (H) => {
        const from: Vec2[] = [
          [0, 0],
          [1000, 0],
          [1000, 1000],
          [0, 1000],
          [500, 300],
        ];
        const to = from.map((p) => apply(H, p));
        fc.pre(to.every((p) => p !== null));
        const S = solveHomography(from, to as Vec2[]);
        expect(S).not.toBeNull();
        for (const p of [
          [250, 750],
          [800, 100],
        ] as Vec2[]) {
          const a = apply(H, p)!;
          const b = apply(S!, p)!;
          expect(close(a[0], b[0], 1e-4) && close(a[1], b[1], 1e-4)).toBe(true);
        }
      }),
    );
  });
});

describe("time-ranged labels", () => {
  /** Applies a planned change the way the database does. */
  function applyChange(labels: TrackLabel[], range: { startT: number; endT: number }, playerId: string | null, n: number) {
    const c = planLabel(labels, range, playerId);
    let next = labels.filter((l) => !c.remove.includes(l.id)).map((l) => {
      const u = c.update.find((x) => x.id === l.id);
      return u ? { ...l, startT: u.startT, endT: u.endT } : l;
    });
    next = [...next, ...c.add.map((a, k) => ({ id: `n${n}-${k}`, trackId: 1, ...a }))];
    return next;
  }

  const edit = fc.record({
    start: fc.double({ min: 0, max: 100, noNaN: true }),
    len: fc.double({ min: 0.1, max: 40, noNaN: true }),
    player: fc.constantFrom("p1", "p2", "p3", null),
  });

  it("a track never has two names at once, after any series of edits", () => {
    fc.assert(
      fc.property(fc.array(edit, { maxLength: 25 }), (edits) => {
        let labels: TrackLabel[] = [];
        edits.forEach((e, n) => {
          labels = applyChange(labels, { startT: e.start, endT: e.start + e.len }, e.player, n);
        });
        const sorted = [...labels].sort((a, b) => a.startT - b.startT);
        for (let k = 1; k < sorted.length; k++) expect(sorted[k]!.startT).toBeGreaterThanOrEqual(sorted[k - 1]!.endT - 1e-9);
        for (const l of labels) expect(l.endT).toBeGreaterThan(l.startT);
      }),
    );
  });

  it("the last name set over a range is the name everywhere inside it", () => {
    fc.assert(
      fc.property(fc.array(edit, { maxLength: 15 }), edit, fc.double({ min: 0.01, max: 0.99, noNaN: true }), (before, last, at) => {
        let labels: TrackLabel[] = [];
        [...before, last].forEach((e, n) => {
          labels = applyChange(labels, { startT: e.start, endT: e.start + e.len }, e.player, n);
        });
        const t = last.start + at * last.len;
        const here = labels.filter((l) => l.startT <= t && t <= l.endT && l.startT !== t && l.endT !== t);
        if (last.player) expect(here.map((l) => l.playerId)).toEqual([last.player]);
        else expect(here).toEqual([]);
      }),
    );
  });
});

describe("overlay frames over the wire", () => {
  const team = fc.constantFrom("A" as const, "B" as const, "unknown" as const);
  const frames = fc
    .record({
      tracks: fc.uniqueArray(fc.integer({ min: 1, max: 60 }), { minLength: 1, maxLength: 8 }),
      teams: fc.array(team, { minLength: 8, maxLength: 8 }),
      opponents: fc.array(fc.boolean(), { minLength: 8, maxLength: 8 }),
      suggested: fc.array(fc.option(fc.constantFrom("s1", "s2")), { minLength: 8, maxLength: 8 }),
      times: fc.uniqueArray(fc.integer({ min: 0, max: 3000 }), { minLength: 1, maxLength: 20 }),
      boxes: fc.array(fc.tuple(fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }), fc.option(fc.constantFrom("p1", "p2")), fc.boolean()), {
        minLength: 160,
        maxLength: 160,
      }),
    })
    .map(({ tracks, teams, opponents, suggested, times, boxes }) =>
      [...times].sort((a, b) => a - b).map((ms, f): OverlayFrame => ({
        t: ms / 15,
        boxes: tracks.map((trackId, k) => {
          const [x, y, playerId, interp] = boxes[(f * 8 + k) % boxes.length]!;
          const opponent = opponents[k]!;
          const suggestion = suggested[k] && !opponent && !playerId ? { playerId: suggested[k]!, fromTrackId: 0, confidence: 0.9 } : null;
          return { trackId, box: [x, y, 0.02, 0.05], interp, playerId: opponent ? null : playerId, suggestion, team: teams[k]!, opponent };
        }),
      })),
    );

  it("unpacking what was packed gives the frames back, boxes to a fifth of a pixel", () => {
    fc.assert(
      fc.property(frames, (original) => {
        const round = unpackOverlayFrames(JSON.parse(JSON.stringify(packOverlayFrames(original))));
        expect(round.length).toBe(original.length);
        round.forEach((f, i) => {
          const o = original[i]!;
          expect(f.t).toBe(o.t);
          expect(f.boxes.map((b) => [b.trackId, b.playerId, b.team, b.opponent, b.interp])).toEqual(
            o.boxes.map((b) => [b.trackId, b.playerId, b.team, b.opponent, b.interp]),
          );
          f.boxes.forEach((b, k) => {
            b.box.forEach((v, j) => expect(Math.abs(v - o.boxes[k]!.box[j]!)).toBeLessThanOrEqual(0.00005 + 1e-12));
            expect(b.suggestion?.playerId ?? null).toBe(o.boxes[k]!.suggestion?.playerId ?? null);
          });
        });
      }),
      { numRuns: 60 },
    );
  });
});

describe("field gaps and the frame lookup", () => {
  const M: FrameMapping = { homography: [1, 0, 0, 0, 1, 0, 0, 0, 1], anchorId: "a", carrySec: 0 };
  const film = fc.record({
    mapped: fc.array(fc.boolean(), { minLength: 0, maxLength: 300 }),
    cuts: fc.uniqueArray(fc.integer({ min: 1, max: 299 }), { maxLength: 6 }),
  });

  it("gaps are in order, inside one shot, at least 5 s long, and hold no mapped frame", () => {
    fc.assert(
      fc.property(film, ({ mapped, cuts }) => {
        const frames = mapped.map((_, k) => ({ t: k }));
        const { gaps, mappedShare } = fieldGaps(frames, mapped.map((m) => (m ? M : null)), cuts.map((c) => c - 0.5), []);
        const shotOf = (t: number) => cuts.filter((c) => c - 0.5 <= t).length;
        gaps.forEach((g, k) => {
          expect(g.end - g.start).toBeGreaterThanOrEqual(5);
          expect(shotOf(g.start)).toBe(shotOf(g.end));
          if (k > 0) expect(g.start).toBeGreaterThan(gaps[k - 1]!.end);
          for (let t = Math.ceil(g.start); t <= g.end; t++) expect(mapped[t]).toBe(false);
        });
        expect(mappedShare).toBeCloseTo(mapped.length ? mapped.filter(Boolean).length / mapped.length : 0);
      }),
    );
  });

  it("the binary search finds the same frame as looking at every one", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.integer({ min: 0, max: 100_000 }), { maxLength: 200 }),
        fc.double({ min: -10, max: 110, noNaN: true }),
        fc.double({ min: 0, max: 2, noNaN: true }),
        (ms, at, gap) => {
          const times = [...ms].sort((a, b) => a - b).map((v) => v / 1000);
          let best = -1;
          times.forEach((t, k) => {
            if (Math.abs(t - at) <= gap && (best < 0 || Math.abs(t - at) < Math.abs(times[best]! - at))) best = k;
          });
          const found = frameIndexAt(times, at, gap);
          if (best < 0) expect(found).toBe(-1);
          else expect(Math.abs(times[found]! - at)).toBe(Math.abs(times[best]! - at));
        },
      ),
    );
  });
});

describe("film dates from titles", () => {
  it("a month and day in the title come back, never after the day the film was added", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 28 }), fc.date({ min: new Date("2024-01-01"), max: new Date("2030-12-31"), noInvalidDate: true }), (m, d, added) => {
        const day = added.toISOString().slice(0, 10);
        const name = filmName(`${m} ${d} practice`, day);
        expect(name.fromTitle).toBe(true);
        expect(Number(name.playedOn.slice(5, 7))).toBe(m);
        expect(Number(name.playedOn.slice(8, 10))).toBe(d);
        expect(name.playedOn <= day).toBe(true);
        // ...and within a year of it.
        expect(Number(day.slice(0, 4)) - Number(name.playedOn.slice(0, 4))).toBeLessThanOrEqual(1);
      }),
    );
  });
});
