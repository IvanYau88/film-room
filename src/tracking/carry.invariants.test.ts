import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { carryNames } from "./carry";
import { planLabel, type TrackLabel } from "./labels";

// Invariants of moving the coach's names to a new tracking of the same film (`moveCoachWork` in the repo,
// `carryNames` here; docs/invariants.md). The sharpest test of all: a re-track that found exactly the same
// boxes under new track ids must give back exactly the coach's names.

interface Frame {
  t: number;
  dets: { track_id: number; box: number[] }[];
}
interface Named {
  trackId: number;
  playerId: string;
  startT: number;
  endT: number;
}

const FPS = 15;
const NEW_ID = (old: number) => old + 100;

/**
 * Up to six people, each tracked over a stretch of the film at their own spot (boxes apart, so a box overlaps
 * only its own copy), and the coach's names on them: a few edits per track with the label route's own
 * `planLabel`, each person only ever named one of their own two players, so nobody is on two boxes at once.
 */
const film = fc
  .record({
    frames: fc.integer({ min: 1, max: 60 }),
    tracks: fc.array(fc.tuple(fc.nat({ max: 59 }), fc.nat({ max: 59 })), { minLength: 1, maxLength: 6 }),
    edits: fc.array(fc.record({ track: fc.nat({ max: 5 }), a: fc.nat({ max: 59 }), b: fc.nat({ max: 59 }), who: fc.constantFrom(0, 1, null) }), { maxLength: 12 }),
  })
  .map(({ frames: n, tracks, edits }) => {
    const spans = tracks.map(([a, b]) => [Math.min(a, b) % n, Math.max(a, b) % n].sort((x, y) => x - y) as [number, number]);
    const old: Frame[] = Array.from({ length: n }, (_, k) => ({
      t: k / FPS,
      dets: spans.flatMap(([a, b], j) => (k >= a && k <= b ? [{ track_id: j + 1, box: [0.02 + 0.15 * j, 0.4, 0.05, 0.12] }] : [])),
    }));
    let labels: TrackLabel[] = [];
    let id = 0;
    for (const e of edits) {
      const j = e.track % spans.length;
      const [first, last] = spans[j]!;
      const range = { startT: Math.max(first, Math.min(e.a, e.b) % n) / FPS, endT: Math.min(last, Math.max(e.a, e.b) % n) / FPS };
      if (range.endT < range.startT) continue;
      const trackId = j + 1;
      const own = labels.filter((l) => l.trackId === trackId);
      const c = planLabel(own, range, e.who === null ? null : `p${trackId}${"ab"[e.who]}`);
      labels = labels
        .filter((l) => !c.remove.includes(l.id))
        .map((l) => {
          const u = c.update.find((x) => x.id === l.id);
          return u ? { ...l, ...u } : l;
        });
      labels.push(...c.add.map((a) => ({ id: `l${id++}`, trackId, ...a })));
    }
    // The same boxes from another job: every track id is new.
    const retracked: Frame[] = old.map((f) => ({ t: f.t, dets: f.dets.map((d) => ({ ...d, track_id: NEW_ID(d.track_id) })) }));
    return { old, retracked, labels: labels.map(({ trackId, playerId, startT, endT }): Named => ({ trackId, playerId, startT, endT })) };
  });

const nameAt = (labels: readonly Named[], trackId: number, t: number) =>
  labels.find((l) => l.trackId === trackId && l.startT <= t && t <= l.endT)?.playerId ?? null;

describe("carryNames on a re-track with the very same boxes", () => {
  it("never puts a different player's name on a box than the coach gave it", () => {
    fc.assert(
      fc.property(film, ({ old, retracked, labels }) => {
        const out = carryNames(old, retracked, labels);
        for (const f of old)
          for (const d of f.dets) {
            const was = nameAt(labels, d.track_id, f.t);
            const now = nameAt(out.labels, NEW_ID(d.track_id), f.t);
            if (now !== null && was !== null) expect(now).toBe(was);
          }
      }),
      { numRuns: 400 },
    );
  });

  it("moves hidden marks and answers to the same box", () => {
    fc.assert(
      fc.property(film, ({ old, retracked, labels }) => {
        const out = carryNames(old, retracked, labels);
        for (const [from, to] of out.trackMap) expect(to).toBe(NEW_ID(from));
      }),
      { numRuns: 300 },
    );
  });

  // COUNTEREXAMPLE. A new track is named whole when one player's matches cover 80% of its frames
  // (`wholeShare`), so the stretch the coach deliberately left unnamed gets the name too. Minimal: one track
  // over 10 frames (0 to 0.6 s), the coach's name p1a on its first 9 (to 0.533 s); the same boxes re-tracked
  // come back named p1a over all 10. On film this is the commonest swap of all: a cutter's track jumps to
  // their defender at a crossing, the coach ends the name there ("Swap here"), and the defender, an
  // opponent nobody names, then carries our player's name on the new run, in every stat read from names.
  it.fails("gives back exactly the coach's names, no more and no fewer boxes", () => {
    const minimal = (() => {
      const old: Frame[] = Array.from({ length: 10 }, (_, k) => ({ t: k / FPS, dets: [{ track_id: 1, box: [0.02, 0.4, 0.05, 0.12] }] }));
      const retracked = old.map((f) => ({ t: f.t, dets: [{ track_id: NEW_ID(1), box: [0.02, 0.4, 0.05, 0.12] }] }));
      return { old, retracked, labels: [{ trackId: 1, playerId: "p1a", startT: 0, endT: 8 / FPS }] };
    })();
    fc.assert(
      fc.property(film, ({ old, retracked, labels }) => {
        const out = carryNames(old, retracked, labels);
        for (const f of old)
          for (const d of f.dets) {
            // Names on stretches of fewer than `minFrames` boxes are dropped on purpose; this asks about the rest.
            const was = labels.find((l) => l.trackId === d.track_id && l.startT <= f.t && f.t <= l.endT);
            const frames = was ? old.filter((g) => g.t >= was.startT && g.t <= was.endT && g.dets.some((e) => e.track_id === d.track_id)).length : 0;
            const now = nameAt(out.labels, NEW_ID(d.track_id), f.t);
            if (!was) expect(now).toBeNull();
            else if (frames >= 3) expect(now).toBe(was.playerId);
          }
      }),
      { examples: [[minimal]], numRuns: 300 },
    );
  });

  // COUNTEREXAMPLE. `unmatched` (shown to the coach as "N earlier names had no matching box and were left out,
  // so check those players") lists every old name but the first of each carried run (`from`), so a name carried
  // as part of a longer run is reported as lost. Minimal: one track over 10 frames named p1a twice, on [0, 0.267]
  // and [0.333, 0.6] (planLabel leaves such pieces when a stretch is renamed back), the same boxes re-tracked:
  // p1a comes back over all 10 boxes, and the second name is reported as left out.
  it.fails("reports as left out only names that carried to no box", () => {
    const minimal = (() => {
      const old: Frame[] = Array.from({ length: 10 }, (_, k) => ({ t: k / FPS, dets: [{ track_id: 1, box: [0.02, 0.4, 0.05, 0.12] }] }));
      const retracked = old.map((f) => ({ t: f.t, dets: [{ track_id: NEW_ID(1), box: [0.02, 0.4, 0.05, 0.12] }] }));
      return {
        old,
        retracked,
        labels: [
          { trackId: 1, playerId: "p1a", startT: 0, endT: 4 / FPS },
          { trackId: 1, playerId: "p1a", startT: 5 / FPS, endT: 9 / FPS },
        ],
      };
    })();
    fc.assert(
      fc.property(film, ({ old, retracked, labels }) => {
        const out = carryNames(old, retracked, labels);
        for (const l of out.unmatched) {
          const carried = old.some(
            (f) => f.t >= l.startT && f.t <= l.endT && f.dets.some((d) => d.track_id === l.trackId) && nameAt(out.labels, NEW_ID(l.trackId), f.t) === l.playerId,
          );
          expect(carried).toBe(false);
        }
      }),
      { examples: [[minimal]], numRuns: 300 },
    );
  });
});

describe("carryNames on a re-track that swaps two people at a crossing", () => {
  /**
   * Up to four people standing apart, each tracked over their own stretch; the coach names some old tracks and
   * marks others (the other team, or "Not a player"), never both on one track. The new tracking has the same
   * boxes, but from frame `at` two people's boxes swap new track ids, as a tracker does at a crossing.
   */
  const swapFilm = fc
    .record({
      frames: fc.integer({ min: 2, max: 90 }),
      spans: fc.array(fc.tuple(fc.nat({ max: 89 }), fc.nat({ max: 89 })), { minLength: 2, maxLength: 4 }),
      work: fc.array(fc.constantFrom("name", "mark", null), { minLength: 4, maxLength: 4 }),
      swap: fc.tuple(fc.nat({ max: 3 }), fc.nat({ max: 3 }), fc.nat({ max: 89 })),
    })
    .map(({ frames: n, spans: raw, work, swap: [i, k, at] }) => {
      const spans = raw.map(([a, b]) => [Math.min(a, b) % n, Math.max(a, b) % n].sort((x, y) => x - y) as [number, number]);
      const box = (j: number) => [0.02 + 0.2 * j, 0.4, 0.05, 0.12];
      const [p, q] = [i % spans.length, k % spans.length];
      const old: Frame[] = Array.from({ length: n }, (_, f) => ({
        t: f / FPS,
        dets: spans.flatMap(([a, b], j) => (f >= a && f <= b ? [{ track_id: j + 1, box: box(j) }] : [])),
      }));
      const slot = (j: number, f: number) => (f < at % n ? j : j === p ? q : j === q ? p : j);
      const retracked: Frame[] = old.map((fr, f) => ({ t: fr.t, dets: fr.dets.map((d) => ({ ...d, track_id: NEW_ID(slot(d.track_id - 1, f) + 1) })) }));
      const labels: Named[] = spans.flatMap(([a, b], j) => (work[j] === "name" ? [{ trackId: j + 1, playerId: `p${j + 1}`, startT: a / FPS, endT: b / FPS }] : []));
      const marked = spans.flatMap((_, j) => (work[j] === "mark" ? [j + 1] : []));
      return { old, retracked, labels, marked };
    });

  // COUNTEREXAMPLE. `trackMap` sends each old track to the new track holding most of its boxes, and two old tracks
  // can have most of their boxes on one new track. `moveCoachWork` (src/db/repo.ts) moves the other-team and
  // "Not a player" marks along it, so a new track gets one person's mark and another person's name. Minimal: A
  // over frames 0 to 30 marked, B over 15 to 45 named, swapped from frame 24: new track 101 holds 77% of A and
  // 71% of B, and is both marked and named from 1.6 s. `repo.invariants.test.ts` shows it through the import.
  it.fails("never gives one new track a coach's name and another person's mark", () => {
    const minimal = (() => {
      const old: Frame[] = Array.from({ length: 46 }, (_, f) => ({
        t: f / FPS,
        dets: [...(f <= 30 ? [{ track_id: 1, box: [0.02, 0.4, 0.05, 0.12] }] : []), ...(f >= 15 ? [{ track_id: 2, box: [0.22, 0.4, 0.05, 0.12] }] : [])],
      }));
      const retracked = old.map((fr, f) => ({ t: fr.t, dets: fr.dets.map((d) => ({ ...d, track_id: NEW_ID((d.track_id === 1) === f < 24 ? 1 : 2) })) }));
      return { old, retracked, labels: [{ trackId: 2, playerId: "p2", startT: 1, endT: 3 }], marked: [1] };
    })();
    fc.assert(
      fc.property(swapFilm, ({ old, retracked, labels, marked }) => {
        const out = carryNames(old, retracked, labels);
        // The marks as `moveCoachWork` moves them.
        const movedMarks = new Set(marked.flatMap((id) => out.trackMap.get(id) ?? []));
        const both = [...new Set(out.labels.map((l) => l.trackId))].filter((id) => movedMarks.has(id));
        expect(both).toEqual([]);
      }),
      { examples: [[minimal]], numRuns: 400 },
    );
  });
});
