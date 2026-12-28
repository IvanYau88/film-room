import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { FIELDS } from "./field";
import type { ThrowOnField } from "./field-map";
import { GOAL_MATCH_SEC, goalStretches, goalWindows, openStretches, prefillGoal } from "./goals";
import type { Throw } from "./throws";

// Invariants of the goal finder (docs/invariants.md): the windows the Goals panel reads throws in cover the film
// with the overlap that keeps a throw whole, every stretch offered is a real stretch of film with its hint
// inside it, and a prefilled goal never has the scorer assist themselves.

describe("goalWindows", () => {
  it("covers the span, each window at most `size` long, neighbours overlapping by `overlap` (every case on a grid)", () => {
    // Exhaustive over whole seconds: starts 0 to 12, ends up to 40, sizes 1 to 12, every overlap below the size.
    let cases = 0;
    for (let from = 0; from <= 12; from++)
      for (let to = from; to <= 40; to++)
        for (let size = 1; size <= 12; size++)
          for (let overlap = 0; overlap < size; overlap++) {
            const w = goalWindows(from, to, size, overlap);
            cases++;
            if (from === to) {
              expect(w).toEqual([]);
              continue;
            }
            const ok =
              w.length > 0 &&
              w[0]!.start === from &&
              w.at(-1)!.end === to &&
              w.every((x) => x.start < x.end && x.end - x.start <= size && x.start >= from && x.end <= to) &&
              w.every((x, k) => k === 0 || w[k - 1]!.end - x.start === overlap);
            if (!ok) expect({ from, to, size, overlap, w }).toBeNull();
          }
    expect(cases).toBe(35_490);
  });

  const span = fc.tuple(fc.double({ min: 0, max: 20_000, noNaN: true }), fc.double({ min: 0, max: 20_000, noNaN: true })).map(([a, b]) => [Math.min(a, b), Math.max(a, b)] as const);

  it("covers any span of the film with the panel's own sizes, whatever the times", () => {
    fc.assert(
      fc.property(span, ([from, to]) => {
        const w = goalWindows(from, to);
        if (from === to) {
          expect(w).toEqual([]);
          return;
        }
        expect(w[0]!.start).toBe(from);
        expect(w.at(-1)!.end).toBe(to);
        for (const [k, x] of w.entries()) {
          expect(x.end - x.start).toBeLessThanOrEqual(300 + 1e-9);
          if (k > 0) expect(w[k - 1]!.end - x.start).toBeGreaterThanOrEqual(15 - 1e-9);
        }
      }),
      { numRuns: 2000 },
    );
  });

  // COUNTEREXAMPLE. The field throws route refuses a window over 300 s, exactly (`secondsWindow`), and a window
  // of `size` from a start that is not a whole number can come out longer in floating point. Minimal: the span
  // 0.2 to 900.2 s gives the window 285.2 to 585.2 s, 300.00000000000006 s long. `routes.invariants.test.ts`
  // shows "Find goals" failing on it through the route.
  it.fails("never asks the route for more than 300 s at once", () => {
    fc.assert(
      fc.property(span, ([from, to]) => {
        for (const x of goalWindows(from, to)) expect(x.end - x.start).toBeLessThanOrEqual(300);
      }),
      { examples: [[[0.2, 900.2]]], numRuns: 2000 },
    );
  });
});

const FIELD = FIELDS.wfdf;
const flight = fc.record({
  start: fc.integer({ min: 0, max: 1200 }).map((v) => v / 10),
  len: fc.integer({ min: 0, max: 60 }).map((v) => v / 10),
  incomplete: fc.boolean(),
  from: fc.integer({ min: -5, max: 105 }),
  to: fc.integer({ min: -5, max: 105 }),
  nearLanding: fc.option(fc.integer({ min: 0, max: 100 }).map((v) => v / 100)),
  thrower: fc.option(fc.constantFrom("p1", "p2", "p3")),
  receiver: fc.option(fc.constantFrom("p1", "p2", "p3")),
});
const game = fc
  .record({ flights: fc.array(flight, { maxLength: 12 }), cuts: fc.uniqueArray(fc.integer({ min: 0, max: 1300 }).map((v) => v / 10), { maxLength: 4 }) })
  .map(({ flights, cuts }) => {
    const throws = flights.map(
      (f, k) =>
        ({
          flightId: k + 1,
          startSec: f.start,
          endSec: f.start + f.len,
          incomplete: f.incomplete,
          thrower: { trackId: null, playerId: f.thrower },
          receiver: { trackId: null, playerId: f.receiver },
        }) as Throw,
    );
    const onField = new Map<number, ThrowOnField>(
      flights.map((f, k) => [k + 1, { flightId: k + 1, m: Math.abs(f.to - f.from), from: [f.from, 18], to: [f.to, 18], nearLanding: f.nearLanding } as ThrowOnField]),
    );
    return { throws, onField, edges: [...cuts].sort((a, b) => a - b) };
  });

describe("goalStretches", () => {
  it("offers stretches in film order, each running forward, with the likely throw inside it", () => {
    fc.assert(
      fc.property(game, ({ throws, onField, edges }) => {
        const out = goalStretches(throws, onField, FIELD, edges);
        expect(goalStretches(throws, onField, FIELDS.soccer, edges)).toEqual([]);
        for (const [k, s] of out.entries()) {
          if (k > 0) expect(s.from).toBeGreaterThanOrEqual(out[k - 1]!.from);
          expect(s.from).toBeLessThanOrEqual(s.to);
          if (s.likely) {
            expect(s.likely.at).toBeGreaterThanOrEqual(s.from);
            expect(s.likely.at).toBeLessThanOrEqual(s.to);
            expect(throws.find((t) => t.flightId === s.likely!.flightId)?.incomplete).toBe(false);
          }
          if (s.why === "cut") expect(edges).toContain(s.to);
        }
        // A stretch the coach marked in or near is no longer open; one with no mark near it still is.
        for (const s of out) {
          expect(openStretches([s], [{ atSec: s.to + GOAL_MATCH_SEC }])).toEqual([]);
          expect(openStretches([s], [{ atSec: s.to + GOAL_MATCH_SEC + 0.01 }])).toEqual([s]);
        }
      }),
      { numRuns: 500 },
    );
  });
});

describe("prefillGoal", () => {
  it("never has the scorer assist themselves, and takes the scorer from a caught throw ending near the mark", () => {
    fc.assert(
      fc.property(game, fc.integer({ min: 0, max: 1300 }).map((v) => v / 10), ({ throws }, at) => {
        const { scorerId, assistId } = prefillGoal(throws, at);
        if (assistId !== null) expect(assistId).not.toBe(scorerId);
        if (scorerId !== null)
          expect(throws.some((t) => !t.incomplete && Math.abs(t.endSec - at) <= 2 && t.receiver.playerId === scorerId)).toBe(true);
      }),
      { numRuns: 500 },
    );
  });
});
