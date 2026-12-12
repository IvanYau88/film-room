import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { TrackEnds, TrackLabel } from "./labels";
import { DEFAULT_LINKS } from "./links";
import { assign, solveMoment } from "./solver";

/** Best total by trying every assignment: the answer `assign` must match. */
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
  it("finds the best total, as trying every assignment does", () => {
    const weight = fc.oneof(fc.constant(-Infinity), fc.double({ min: -5, max: 10, noNaN: true }));
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 6 }),
        fc.integer({ min: 0, max: 6 }),
        fc.array(weight, { minLength: 36, maxLength: 36 }),
        (rows, cols, cells) => {
          const w = Array.from({ length: rows }, (_, i) => Array.from({ length: cols }, (_, j) => cells[i * 6 + j]!));
          const match = assign(w, cols);
          const taken = match.filter((j) => j >= 0);
          expect(new Set(taken).size).toBe(taken.length);
          match.forEach((j, i) => {
            if (j >= 0) expect(w[i]![j]!).toBeGreaterThan(0);
          });
          const total = match.reduce((s, j, i) => s + (j >= 0 ? w[i]![j]! : 0), 0);
          expect(total).toBeCloseTo(bruteBest(w, cols), 6);
        },
      ),
    );
  });

  it("handles nothing to assign", () => {
    expect(assign([], 3)).toEqual([]);
    expect(assign([[1, 2]], 0)).toEqual([-1]);
  });
});

const track = (trackId: number, look: number[], firstT = 0, lastT = 10): TrackEnds => ({
  trackId,
  firstT,
  lastT,
  firstBox: [0.1, 0.1, 0.02, 0.05],
  lastBox: [0.1, 0.1, 0.02, 0.05],
  team: "unknown",
  look,
});

describe("solveMoment", () => {
  const looks = new Map([
    ["sam", [0, 0]],
    ["alex", [3, 0]],
    ["jo", [0, 3]],
  ]);

  it("gives each person on screen a different player, the closest-looking overall", () => {
    // Track 2 looks like Sam a little more than track 1 does, but track 1 is nearer Alex than anyone else is.
    const picks = solveMoment([track(1, [1.4, 0]), track(2, [0.3, 0]), track(3, [0, 2.9])], [], looks, new Map());
    expect(Object.fromEntries(picks.map((p) => [p.trackId, p.playerId]))).toEqual({ 1: "alex", 2: "sam", 3: "jo" });
  });

  it("never offers a player named elsewhere at the time, or one the coach turned down", () => {
    const named: TrackLabel[] = [{ id: "l", trackId: 9, playerId: "sam", startT: 0, endT: 20 }];
    const picks = solveMoment([track(1, [0, 0]), track(2, [3, 0])], named, looks, new Map(), {
      rejected: new Map([["alex", new Set([2])]]),
    });
    expect(picks.find((p) => p.trackId === 1)?.playerId).not.toBe("sam");
    expect(picks.find((p) => p.trackId === 2)?.playerId).not.toBe("alex");
  });

  it("names a track saying a player's number, with no look and before they are named", () => {
    const numbers = { byPlayer: new Map([["kai", "24"], ["sam", "5"]]), roster: new Set(["24", "5"]), logOdds: 4 };
    const saying = (id: number, n: string): TrackEnds => ({ ...track(id, [0, 0]), look: undefined, jersey: { [n]: 6 } });
    const picks = solveMoment([saying(1, "24"), { ...track(2, [0, 0]), jersey: { "5": 6 } }], [], looks, new Map(), { numbers });
    expect(Object.fromEntries(picks.map((p) => [p.trackId, p.playerId]))).toEqual({ 1: "kai", 2: "sam" });
  });

  it("never offers a player for a track saying a teammate's number", () => {
    const numbers = { byPlayer: new Map([["sam", "5"], ["kai", "24"]]), roster: new Set(["24", "5"]), logOdds: 4 };
    // Looks exactly like Sam, but wears 24.
    const picks = solveMoment([{ ...track(1, [0, 0]), jersey: { "24": 6 } }], [], looks, new Map(), { numbers });
    expect(picks.map((p) => p.playerId)).toEqual(["kai"]);
  });

  it("leaves out a person nobody looks enough like", () => {
    const picks = solveMoment([track(1, [9, 9])], [], looks, new Map(), { minLogOdds: 0 });
    expect(picks).toEqual([]);
  });

  it("weighs the tracker's team read only when asked", () => {
    const close = new Map([
      ["sam", [0, 0]],
      ["alex", [0.05, 0]],
    ]);
    const teams = new Map<string, "A" | "B">([
      ["sam", "A"],
      ["alex", "B"],
    ]);
    const onB = { ...track(1, [0, 0]), team: "B" as const };
    expect(solveMoment([onB], [], close, teams, { params: DEFAULT_LINKS })[0]?.playerId).toBe("sam");
    expect(solveMoment([onB], [], close, teams, { solver: { teamAgree: 0.9 } })[0]?.playerId).toBe("alex");
  });
});

describe("solveMoment with a look margin", () => {
  const looks = new Map([
    ["a", [0, 0]],
    ["b", [10, 0]],
  ]);
  it("offers the closest player only when the next is that many times farther", () => {
    const clear = track(1, [1, 0]);
    const unsure = track(2, [4.5, 0]);
    const picks = solveMoment([clear, unsure], [], looks, new Map(), { margin: 1.5 });
    expect(picks.map((p) => [p.trackId, p.playerId])).toEqual([[1, "a"]]);
  });
});
