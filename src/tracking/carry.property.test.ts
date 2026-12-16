import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { carriedHidden, carryNames } from "./carry";
import type { TrackEnds } from "./labels";

// Property tests for bugs fixed in carrying the coach's work to another tracking of the film.

const HZ = 15;
const FRAMES = 30;
/** A few places a box can be, so old and new boxes land on each other often and tracks cross. */
const boxAt = (cell: number) => [0.1 + 0.15 * cell, 0.3, 0.1, 0.2];

/** A person who stands in one place, then perhaps moves to another: boxes that stay matched for many frames. */
const track = fc
  .record({
    from: fc.integer({ min: 0, max: FRAMES - 4 }),
    len: fc.integer({ min: 4, max: FRAMES }),
    cell: fc.integer({ min: 0, max: 4 }),
    movesAt: fc.integer({ min: 0, max: FRAMES }),
    then: fc.integer({ min: 0, max: 4 }),
  })
  .map(({ from, len, cell, movesAt, then }) => ({ from, cells: Array.from({ length: len }, (_, k) => (k < movesAt ? cell : then)) }));

function frames(tracks: { from: number; cells: number[] }[], firstId: number) {
  return Array.from({ length: FRAMES }, (_, i) => ({
    t: i / HZ,
    dets: tracks.flatMap((tr, k) => {
      const cell = tr.cells[i - tr.from];
      return cell === undefined ? [] : [{ track_id: firstId + k, box: boxAt(cell) }];
    }),
  }));
}

const film = fc
  .record({
    oldTracks: fc.array(track, { minLength: 1, maxLength: 4 }),
    newTracks: fc.array(track, { minLength: 1, maxLength: 4 }),
    // Long names by few players, so the same player is often named on two old tracks at once (an old mistake).
    names: fc.array(
      fc.record({
        track: fc.nat({ max: 3 }),
        playerId: fc.constantFrom("p1", "p2"),
        start: fc.integer({ min: 0, max: 10 }),
        len: fc.integer({ min: 8, max: FRAMES }),
      }),
      { maxLength: 6 },
    ),
  })
  .map(({ oldTracks, newTracks, names }) => ({
    oldFrames: frames(oldTracks, 1),
    newFrames: frames(newTracks, 101),
    labels: names.map((n) => ({ trackId: 1 + (n.track % oldTracks.length), playerId: n.playerId, startT: n.start / HZ, endT: (n.start + n.len) / HZ })),
  }));

describe("names carried to a newer tracking", () => {
  // b18e944: a new tracking used to drop every name. Carried names must not put two players on one new track or
  // one player in two places, and every name that could not be placed is listed for the coach.
  it("never put two players on one track at once, or one player on two, and list every name left behind", () => {
    fc.assert(
      fc.property(film, ({ oldFrames, newFrames, labels }) => {
        const { labels: carried, unmatched } = carryNames(oldFrames, newFrames, labels);
        const span = new Map<number, [number, number]>();
        for (const f of newFrames) for (const d of f.dets) span.set(d.track_id, [span.get(d.track_id)?.[0] ?? f.t, f.t]);
        for (const [i, a] of carried.entries()) {
          const [first, last] = span.get(a.trackId)!;
          expect(a.startT).toBeGreaterThanOrEqual(first);
          expect(a.endT).toBeLessThanOrEqual(last);
          expect(a.endT).toBeGreaterThanOrEqual(a.startT);
          for (const b of carried.slice(i + 1)) {
            const together = a.startT <= b.endT && b.startT <= a.endT;
            if (a.trackId === b.trackId) expect(together).toBe(false);
            else if (a.playerId === b.playerId) expect(together).toBe(false);
          }
        }
        for (const l of unmatched) expect(labels).toContain(l);
        for (const l of labels) if (!unmatched.includes(l)) expect(carried.some((c) => c.playerId === l.playerId)).toBe(true);
      }),
      { numRuns: 300 },
    );
  });
});

describe("hidden tracks when the same tracking is delivered again", () => {
  const ends = (trackId: number, tagged: boolean): TrackEnds => ({
    trackId,
    firstT: 0,
    lastT: 1,
    firstBox: [0, 0, 0.1, 0.1],
    lastBox: [0, 0, 0.1, 0.1],
    team: null,
    ...(tagged ? { offField: "ground" as const } : {}),
  });
  const ids = fc.uniqueArray(fc.integer({ min: 1, max: 12 }), { maxLength: 12 });

  // 83fefe8 (review, "Unhide untagged suggestions on re-delivery"): a suggestion the tracker no longer makes is
  // shown again; a coach's own Not a player marks stay, and a person the coach put back stays back.
  it("keep the coach's marks and restores, and follow the tracker only for its own suggestions", () => {
    fc.assert(
      fc.property(ids, ids, ids, (oldHidden, wasTagged, nowTagged) => {
        const oldTracks = Array.from({ length: 12 }, (_, k) => ends(k + 1, wasTagged.includes(k + 1)));
        const hidden = carriedHidden(oldHidden, oldTracks, nowTagged);
        expect(hidden).toEqual([...new Set(hidden)].sort((a, b) => a - b));
        for (let id = 1; id <= 12; id++) {
          const [was, now, marked] = [wasTagged.includes(id), nowTagged.includes(id), oldHidden.includes(id)];
          if (marked && !was) expect(hidden).toContain(id);
          if (was && !marked) expect(hidden).not.toContain(id);
          if (was && !now) expect(hidden).not.toContain(id);
          if (!was && now) expect(hidden).toContain(id);
          if (!marked && !now) expect(hidden).not.toContain(id);
        }
      }),
    );
  });
});
