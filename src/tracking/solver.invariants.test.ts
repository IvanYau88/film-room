import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { TrackEnds, TrackLabel } from "./labels";
import { DEFAULT_LINKS } from "./links";
import { assign, solveMoment } from "./solver";

// Invariants of the point solver (docs/invariants.md): the assignment is the best one there is, and a set of
// names never puts one player on two boxes or offers a player the coach ruled out.

/** Best total over every way of giving rows distinct columns (positive weights only). */
function bruteBest(w: number[][], cols: number): number {
  let best = 0;
  const used = new Set<number>();
  const walk = (i: number, total: number) => {
    if (i === w.length) {
      best = Math.max(best, total);
      return;
    }
    walk(i + 1, total);
    for (let j = 0; j < cols; j++) {
      const v = w[i]![j]!;
      if (used.has(j) || !(v > 0)) continue;
      used.add(j);
      walk(i + 1, total + v);
      used.delete(j);
    }
  };
  walk(0, 0);
  return best;
}

describe("assign", () => {
  it("is optimal and a matching for every matrix up to 3 x 3 over {not allowed, 0, 1, 3} (all 270,763 of them)", () => {
    // Exhaustive: every shape from 0 x 0 to 3 x 3 and every filling of it from four weights, ties included.
    const values = [-Infinity, 0, 1, 3];
    let checked = 0;
    for (let rows = 0; rows <= 3; rows++)
      for (let cols = 0; cols <= 3; cols++) {
        const cells = rows * cols;
        for (let code = 0; code < values.length ** cells; code++) {
          let c = code;
          const w = Array.from({ length: rows }, () =>
            Array.from({ length: cols }, () => {
              const v = values[c % values.length]!;
              c = Math.floor(c / values.length);
              return v;
            }),
          );
          const match = assign(w, cols);
          const taken = match.filter((j) => j >= 0);
          let total = 0;
          let ok = match.length === rows && new Set(taken).size === taken.length;
          match.forEach((j, i) => {
            if (j < 0) return;
            if (!(w[i]![j]! > 0)) ok = false;
            total += w[i]![j]!;
          });
          if (!ok || total !== bruteBest(w, cols)) expect({ w, match }).toEqual("an optimal matching");
          checked++;
        }
      }
    expect(checked).toBe(270_763);
  });
});

describe("solveMoment", () => {
  const PLAYERS = ["p1", "p2", "p3", "p4", "p5"];
  const look = fc.array(fc.integer({ min: -30, max: 30 }).map((v) => v / 10), { minLength: 3, maxLength: 3 });
  const moment = fc.record({
    tracks: fc.uniqueArray(
      fc.record({ trackId: fc.integer({ min: 1, max: 12 }), look: fc.option(look, { nil: undefined }), firstT: fc.integer({ min: 0, max: 20 }), len: fc.integer({ min: 0, max: 20 }) }),
      { selector: (t) => t.trackId, maxLength: 7 },
    ),
    looks: fc.array(fc.tuple(fc.constantFrom(...PLAYERS), look), { maxLength: 5 }),
    named: fc.array(fc.record({ trackId: fc.integer({ min: 13, max: 20 }), playerId: fc.constantFrom(...PLAYERS), startT: fc.integer({ min: 0, max: 40 }), len: fc.integer({ min: 0, max: 10 }) }), { maxLength: 4 }),
    rejected: fc.array(fc.tuple(fc.constantFrom(...PLAYERS), fc.integer({ min: 1, max: 12 })), { maxLength: 4 }),
    minLogOdds: fc.constantFrom(0, -1, 1),
    margin: fc.constantFrom(null, 1.5),
  });

  it("names each box a different player, never one turned down for it or named on another box at the time", () => {
    fc.assert(
      fc.property(moment, (m) => {
        const tracks: TrackEnds[] = m.tracks.map((t) => ({
          trackId: t.trackId,
          firstT: t.firstT,
          lastT: t.firstT + t.len,
          firstBox: [0.1, 0.1, 0.02, 0.05],
          lastBox: [0.1, 0.1, 0.02, 0.05],
          team: "unknown",
          look: t.look,
        }));
        const labels: TrackLabel[] = m.named.map((l, k) => ({ id: `l${k}`, trackId: l.trackId, playerId: l.playerId, startT: l.startT, endT: l.startT + l.len }));
        const rejected = new Map<string, Set<number>>();
        for (const [p, t] of m.rejected) rejected.set(p, (rejected.get(p) ?? new Set()).add(t));
        const picks = solveMoment(tracks, labels, new Map(m.looks), new Map(), { rejected, minLogOdds: m.minLogOdds, margin: m.margin });
        expect(new Set(picks.map((p) => p.playerId)).size).toBe(picks.length);
        expect(new Set(picks.map((p) => p.trackId)).size).toBe(picks.length);
        const slack = DEFAULT_LINKS.busySlackSec;
        for (const p of picks) {
          const t = tracks.find((x) => x.trackId === p.trackId)!;
          expect(rejected.get(p.playerId)?.has(p.trackId) ?? false).toBe(false);
          const busy = labels.some((l) => l.playerId === p.playerId && l.startT < t.lastT - slack && t.firstT + slack < l.endT);
          expect(busy).toBe(false);
          expect(Number.isFinite(p.logOdds)).toBe(true);
          if (m.margin === null) expect(p.logOdds).toBeGreaterThan(m.minLogOdds);
        }
      }),
      { numRuns: 500 },
    );
  });
});
