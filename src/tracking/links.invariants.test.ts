import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Box, TrackEnds, TrackLabel } from "./labels";
import { DEFAULT_LINKS, jointPosteriors, overlap, queryPosterior, suggestLabels, type Query } from "./links";

// Invariants of the name suggestions (docs/invariants.md): probabilities are probabilities, and a player is in
// one place at a time, so two boxes on screen together are never both offered as the same player for sure.

const ASPECT = 16 / 9;
const box = (cx: number, cy: number, h = 0.1): Box => [cx - h / 3 / ASPECT, cy - h / 2, h / 3 / ASPECT, h];
const track = (trackId: number, firstT: number, lastT: number, cx: number, look: number[]): TrackEnds => ({
  trackId,
  firstT,
  lastT,
  firstBox: box(cx, 0.5),
  lastBox: box(cx, 0.5),
  lastVel: null,
  team: null,
  look,
});
const end = (t: TrackEnds, firstT: number, lastT: number): TrackEnds => ({ ...t, firstT, lastT });

/** A log weight as the link model gives them: mostly moderate, some huge or tiny, now and then impossible. */
const logWeight = fc.oneof(
  { weight: 8, arbitrary: fc.integer({ min: -400, max: 400 }).map((v) => v / 20) },
  { weight: 1, arbitrary: fc.integer({ min: -700, max: 700 }) },
  { weight: 1, arbitrary: fc.constant(-Infinity) },
);

const PLAYERS = ["p1", "p2", "p3", "p4"];
const queries = fc
  .array(
    fc.record({
      firstT: fc.integer({ min: 0, max: 30 }),
      len: fc.integer({ min: 0, max: 15 }),
      options: fc.uniqueArray(fc.record({ playerId: fc.constantFrom(...PLAYERS), far: fc.boolean(), logWeight }), { selector: (o) => o.playerId, minLength: 1, maxLength: 4 }),
      elseLogWeight: fc.integer({ min: -200, max: 200 }).map((v) => v / 20),
    }),
    { minLength: 1, maxLength: 6 },
  )
  .map((qs) =>
    qs.map(
      (q, k): Query => ({
        track: track(k + 1, q.firstT, q.firstT + q.len, 0.5, [0]),
        options: q.options.map((o) => ({ ...o, fromTrackId: 0 })),
        elseLogWeight: q.elseLogWeight,
      }),
    ),
  );

const sumsToOne = (row: number[]) => {
  for (const p of row) {
    expect(p).toBeGreaterThanOrEqual(0);
    expect(p).toBeLessThanOrEqual(1 + 1e-12);
  }
  expect(Math.abs(row.reduce((s, p) => s + p, 0) - 1)).toBeLessThan(1e-9);
};

describe("posteriors", () => {
  it("of one track are probabilities that add up to one, whatever the weights", () => {
    fc.assert(
      fc.property(queries, (qs) => {
        for (const q of qs) sumsToOne(queryPosterior(q));
      }),
      { numRuns: 500 },
    );
  });

  it("weighed jointly are probabilities that add up to one for each track", () => {
    fc.assert(
      fc.property(queries, (qs) => {
        const out = jointPosteriors(qs, DEFAULT_LINKS);
        expect(out.size).toBe(qs.length);
        for (const q of qs) {
          expect(out.get(q)).toHaveLength(q.options.length + 1);
          sumsToOne(out.get(q)!);
        }
      }),
      { numRuns: 500 },
    );
  });

  // COUNTEREXAMPLE. Queries are weighed together only when they share a player through a near option or a far
  // one at least `minRunnerUp` likely on its own (`clusters`); a far option below that is left out of the joint
  // even when the other track has the same player. In its own cluster the faint option can still grow: once
  // its likelier options are taken by another track there, the rest of the mass goes to it. Minimal: track q
  // with options p2 (near, weight e^5.36), p1 (far, look only, e^-0.39) against "someone else" (e^-4.08); track r
  // on screen with q is p2 almost surely (e^12.27); track s, also on screen with q, is p1 almost surely. Jointly
  // q is p1 with 0.976 and s is p1 with 0.99999: 1.98 between two boxes at the same moment.
  it.fails("never put more than all of a player between two boxes on screen together", () => {
    const at = (k: number, firstT: number, lastT: number, options: [string, boolean, number][], elseLogWeight: number): Query => ({
      track: track(k, firstT, lastT, 0.5, [0]),
      options: options.map(([playerId, far, logWeight]) => ({ playerId, far, logWeight, fromTrackId: 0 })),
      elseLogWeight,
    });
    const minimal = [
      at(5, 18.5, 30, [["p2", false, 5.36], ["p1", true, -0.39]], -4.08),
      at(4, 18.5, 30, [["p2", false, 12.27]], -4.08),
      at(3, 10.2, 30, [["p1", false, 12.27]], -4.08),
    ];
    fc.assert(
      fc.property(queries, (qs) => {
        const out = jointPosteriors(qs, DEFAULT_LINKS);
        for (const a of qs)
          for (const b of qs) {
            if (a === b || !overlap(a.track, b.track)) continue;
            for (const [k, o] of a.options.entries()) {
              const m = b.options.findIndex((x) => x.playerId === o.playerId);
              if (m >= 0) expect(out.get(a)![k]! + out.get(b)![m]!).toBeLessThanOrEqual(1 + 1e-9);
            }
          }
      }),
      { examples: [[minimal]], numRuns: 500 },
    );
  });
});

describe("suggestLabels", () => {
  // COUNTEREXAMPLE, end to end: the joint gap above reached from real tracks. p1 (track 1) is last named at 10 s
  // and p2 (track 2) at 18.3 s. Track 3 starts at 10.2 s where p1's box ended and looks like p1: "p1", sure.
  // Tracks 4 and 5 start at 18.5 s where p2's box ended; 4 looks like p2, 5 looks like p1 but is too long after
  // p1's last name (8.5 s) for motion to link them. Track 4 takes p2, so the model is left with "p1" for track
  // 5, sure as well, while track 3 is still on screen: two boxes side by side from 18.5 s to 30 s both offered
  // as p1 alone. Taking both puts p1 in two places (the label route then moves the name off the other box).
  it.fails("never offers one player for sure on two boxes on screen together", () => {
    const P1 = [0, 0, 0, 0];
    const P2 = [4, 0, 0, 0];
    const tracks = [
      track(1, 0, 10, 0.2, P1),
      track(2, 0, 18.3, 0.7, P2),
      end(track(3, 0, 0, 0.2, P1), 10.2, 30),
      end(track(4, 0, 0, 0.7, P2), 18.5, 30),
      end(track(5, 0, 0, 0.72, P1), 18.5, 30),
    ];
    const labels: TrackLabel[] = [
      { id: "a", trackId: 1, playerId: "p1", startT: 0, endT: 10 },
      { id: "b", trackId: 2, playerId: "p2", startT: 0, endT: 18.3 },
    ];
    const out = suggestLabels(tracks, labels, [], ASPECT);
    const sure = [...out].filter(([, s]) => !s.alternative && s.confidence >= DEFAULT_LINKS.nameThreshold);
    for (const [a, sa] of sure)
      for (const [b, sb] of sure) {
        if (a >= b || sa.playerId !== sb.playerId) continue;
        const ta = tracks.find((t) => t.trackId === a)!;
        const tb = tracks.find((t) => t.trackId === b)!;
        expect({ tracks: [a, b], player: sa.playerId, together: overlap(ta, tb) }).toEqual({ tracks: [a, b], player: sa.playerId, together: false });
      }
  });
});
