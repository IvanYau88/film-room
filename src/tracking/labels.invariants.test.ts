import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { exclusiveName } from "./conflict-fix";
import { MIN_CONFLICT_SEC, nameConflicts } from "./conflicts";
import { labelAt, planLabel, type TrackLabel } from "./labels";

// Invariants of the coach's names over time (docs/invariants.md): a track has one name at a time, a player
// is on one box at a time, and the clash list finds every place they are not.

const PLAYERS = ["p1", "p2", "p3"];
/** Times on a 0.01 s grid (equal ends and touching names are common), now and then off the grid. */
const time = fc.oneof({ weight: 4, arbitrary: fc.integer({ min: 0, max: 3000 }).map((v) => v / 100) }, fc.double({ min: 0, max: 30, noNaN: true }));
const range = fc.tuple(time, time).map(([a, b]) => ({ startT: Math.min(a, b), endT: Math.max(a, b) }));

let nextId = 0;
/** A planned change applied the way the database applies it (`labelTrack`). */
function apply(labels: TrackLabel[], trackId: number, r: { startT: number; endT: number }, playerId: string | null): TrackLabel[] {
  const own = labels.filter((l) => l.trackId === trackId);
  const c = planLabel(own, r, playerId);
  const rest = labels
    .filter((l) => !c.remove.includes(l.id))
    .map((l) => {
      const u = c.update.find((x) => x.id === l.id);
      return u ? { ...l, startT: u.startT, endT: u.endT } : l;
    });
  return [...rest, ...c.add.map((a) => ({ id: `n${nextId++}`, trackId, ...a }))];
}

const key = (ls: readonly TrackLabel[]) =>
  ls.map((l) => `${l.trackId}:${l.playerId}:${l.startT}:${l.endT}`).sort();

const edit = fc.record({ trackId: fc.integer({ min: 1, max: 3 }), range, playerId: fc.constantFrom<string | null>(...PLAYERS, null) });

describe("planLabel", () => {
  it("leaves each track with at most one name at any moment, and no empty or reversed name, after any edits", () => {
    fc.assert(
      fc.property(fc.array(edit, { maxLength: 30 }), (edits) => {
        let labels: TrackLabel[] = [];
        for (const e of edits) labels = apply(labels, e.trackId, e.range, e.playerId);
        for (const l of labels) expect(l.endT).toBeGreaterThanOrEqual(l.startT);
        for (const a of labels)
          for (const b of labels) {
            if (a === b || a.trackId !== b.trackId) continue;
            // Closed ranges may touch at one instant; they never share a stretch.
            expect(Math.min(a.endT, b.endT) - Math.max(a.startT, b.startT)).toBeLessThanOrEqual(0);
          }
      }),
      { numRuns: 400 },
    );
  });

  it("gives the same names when the same edit is made twice", () => {
    fc.assert(
      fc.property(fc.array(edit, { maxLength: 15 }), edit, (before, again) => {
        let labels: TrackLabel[] = [];
        for (const e of before) labels = apply(labels, e.trackId, e.range, e.playerId);
        const once = apply(labels, again.trackId, again.range, again.playerId);
        const twice = apply(once, again.trackId, again.range, again.playerId);
        expect(key(twice)).toEqual(key(once));
      }),
      { numRuns: 400 },
    );
  });

  it("changes nothing outside the edited range but the slivers under 0.05 s next to it", () => {
    fc.assert(
      fc.property(fc.array(edit, { maxLength: 15 }), edit, time, (before, e, t) => {
        let labels: TrackLabel[] = [];
        for (const x of before) labels = apply(labels, x.trackId, x.range, x.playerId);
        const after = apply(labels, e.trackId, e.range, e.playerId);
        fc.pre(t < e.range.startT - 0.05 || t > e.range.endT + 0.05);
        for (const trackId of [1, 2, 3]) expect(labelAt(after, trackId, t)?.playerId).toBe(labelAt(labels, trackId, t)?.playerId);
      }),
      { numRuns: 400 },
    );
  });
});

describe("naming a box (the label route)", () => {
  /** What PUT .../tracking/labels does with a name: `exclusiveName`, the clears, then the name. */
  function name(labels: TrackLabel[], hidden: ReadonlySet<number>, trackId: number, playerId: string, wanted: { startT: number; endT: number }, at: number) {
    const { range: r, clears } = exclusiveName(labels, hidden, trackId, playerId, wanted, at);
    let out = labels;
    for (const c of clears) out = apply(out, c.trackId, c, null);
    return { labels: apply(out, trackId, r, playerId), range: r };
  }

  it("never leaves the player on a second visible box while the new name runs", () => {
    fc.assert(
      fc.property(
        fc.array(edit, { maxLength: 20 }),
        fc.integer({ min: 1, max: 3 }),
        fc.constantFrom(...PLAYERS),
        range,
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.subarray([1, 2, 3]),
        (before, trackId, playerId, wanted, where, hiddenIds) => {
          let labels: TrackLabel[] = [];
          for (const e of before) labels = apply(labels, e.trackId, e.range, e.playerId);
          const hidden = new Set(hiddenIds.filter((id) => id !== trackId));
          const at = wanted.startT + where * (wanted.endT - wanted.startT);
          const { labels: after, range: r } = name(labels, hidden, trackId, playerId, wanted, at);
          expect(r.startT).toBeGreaterThanOrEqual(wanted.startT);
          expect(r.endT).toBeLessThanOrEqual(wanted.endT);
          for (const l of after) {
            if (l.playerId !== playerId || l.trackId === trackId || hidden.has(l.trackId)) continue;
            expect(Math.min(l.endT, r.endT) - Math.max(l.startT, r.startT)).toBeLessThanOrEqual(1e-9);
          }
        },
      ),
      { numRuns: 400 },
    );
  });
});

describe("nameConflicts", () => {
  const labelSet = fc.array(
    fc.record({ trackId: fc.integer({ min: 1, max: 5 }), playerId: fc.constantFrom(...PLAYERS), range }),
    { maxLength: 14 },
  ).map((ls) => ls.map((l, k): TrackLabel => ({ id: `l${k}`, trackId: l.trackId, playerId: l.playerId, ...l.range })));

  it("reports every stretch of 0.5 s or more where a player is on two visible boxes, and nothing else", () => {
    fc.assert(
      fc.property(labelSet, fc.subarray([1, 2, 3, 4, 5]), (labels, hiddenIds) => {
        const hidden = new Set(hiddenIds);
        const found = nameConflicts(labels, hidden);
        const covers = (a: TrackLabel, b: TrackLabel) =>
          found.some(
            (c) =>
              c.playerId === a.playerId &&
              ((c.older === a.trackId && c.newer === b.trackId) || (c.older === b.trackId && c.newer === a.trackId)) &&
              c.startT <= Math.max(a.startT, b.startT) &&
              Math.min(a.endT, b.endT) <= c.endT,
          );
        for (const a of labels)
          for (const b of labels) {
            if (a.playerId !== b.playerId || a.trackId === b.trackId || hidden.has(a.trackId) || hidden.has(b.trackId)) continue;
            if (Math.min(a.endT, b.endT) - Math.max(a.startT, b.startT) >= MIN_CONFLICT_SEC) expect(covers(a, b)).toBe(true);
          }
        const keys = new Set<string>();
        for (const c of found) {
          expect(c.older).not.toBe(c.newer);
          expect(hidden.has(c.older) || hidden.has(c.newer)).toBe(false);
          expect(c.endT - c.startT).toBeGreaterThanOrEqual(MIN_CONFLICT_SEC);
          const k = `${c.playerId}:${Math.min(c.older, c.newer)}:${Math.max(c.older, c.newer)}`;
          expect(keys.has(k)).toBe(false);
          keys.add(k);
          // Some pair of the player's names on those two boxes really does overlap by MIN_CONFLICT_SEC.
          const real = labels.some(
            (a) =>
              a.playerId === c.playerId &&
              a.trackId === c.older &&
              labels.some((b) => b.playerId === c.playerId && b.trackId === c.newer && Math.min(a.endT, b.endT) - Math.max(a.startT, b.startT) >= MIN_CONFLICT_SEC),
          );
          expect(real).toBe(true);
        }
      }),
      { numRuns: 500 },
    );
  });
});
