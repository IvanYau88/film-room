import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { FIELDS, type Vec2 } from "./field";
import { hullArea, MAX_SPEED_MS, MAX_SPEED_RES_M, playerStats, smoothPath, spaceControl, type PathPoint } from "./field-metrics";

// Invariants of the distance and speed numbers (docs/invariants.md): they feed every player card and the
// Stats tab, so they must hold whatever path the tracking hands them.

/** Gaps between samples: mostly 15 fps, some frames dropped, now and then a long gap or the same moment twice. */
const gapMs = fc.oneof(
  { weight: 20, arbitrary: fc.constant(67) },
  { weight: 4, arbitrary: fc.integer({ min: 1, max: 600 }) },
  { weight: 1, arbitrary: fc.integer({ min: 600, max: 5000 }) },
  { weight: 1, arbitrary: fc.constant(0) },
);

/** Steps in metres per sample: standing, jogging, sprinting, now and then a jump to someone else. */
const stepM = fc.oneof(
  { weight: 10, arbitrary: fc.integer({ min: -60, max: 60 }).map((v) => v / 100) },
  { weight: 1, arbitrary: fc.integer({ min: -4000, max: 4000 }).map((v) => v / 100) },
);

const path = fc
  .array(fc.record({ gap: gapMs, dx: stepM, dy: stepM, res: fc.option(fc.integer({ min: 1, max: 60 }).map((v) => v / 100), { nil: undefined }) }), {
    minLength: 0,
    maxLength: 150,
    size: "max",
  })
  .map((steps) => {
    let ms = 0;
    let x = 50;
    let y = 18;
    return steps.map(({ gap, dx, dy, res }): PathPoint => {
      ms += gap;
      x += dx;
      y += dy;
      return res === undefined ? { t: ms / 1000, p: [x, y] } : { t: ms / 1000, p: [x, y], res };
    });
  });

/** Equal but for rounding: the moving average keeps running sums, which leave a residue of about 1e-14 m. */
const near = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

describe("playerStats", () => {
  it("never reads a speed above MAX_SPEED_MS, a negative distance or more ground than the time allows", () => {
    // Callers only ever pass a path with at least one point (`fieldPaths`, `cardRuns`): for an empty one
    // `jumps` comes out as -1.
    fc.assert(
      fc.property(path, (p) => {
        fc.pre(p.length > 0);
        const s = playerStats(p);
        expect(s.distanceM).toBeGreaterThanOrEqual(0);
        if (s.topSpeedMs !== null) {
          expect(s.topSpeedMs).toBeGreaterThanOrEqual(0);
          expect(s.topSpeedMs).toBeLessThanOrEqual(MAX_SPEED_MS);
        }
        expect(s.distanceM).toBeLessThanOrEqual(MAX_SPEED_MS * s.mappedSec + 1e-9);
        expect(s.coarseSec).toBeLessThanOrEqual(s.mappedSec + 1e-9);
        expect(s.jumps).toBeGreaterThanOrEqual(0);
        expect(s.fastRuns).toBeGreaterThanOrEqual(0);
        const span = p.length ? p.at(-1)!.t - p[0]!.t : 0;
        expect(s.mappedSec).toBeLessThanOrEqual(span + 1e-9);
      }),
      { numRuns: 400 },
    );
  });

  it("adds up to the same numbers as its playback readings", () => {
    // The player card's running totals (`read`) end where the Stats tab's totals are.
    fc.assert(
      fc.property(path, (p) => {
        let metres = 0;
        let top: number | null = null;
        const s = playerStats(p, (_t, m, _sec, v) => {
          metres += m;
          if (v !== null && (top === null || v > top)) top = v;
        });
        expect(near(metres, s.distanceM)).toBe(true);
        expect(top).toBe(s.topSpeedMs);
      }),
      { numRuns: 300 },
    );
  });

  it("does not depend on where the field's origin is or which way round it is", () => {
    // Anchors clicked from either end, or the other sideline first, give the same field turned or moved.
    fc.assert(
      fc.property(path, fc.integer({ min: -100, max: 100 }), fc.integer({ min: -100, max: 100 }), fc.constantFrom(1, -1), fc.boolean(), (p, ox, oy, sign, swap) => {
        const moved = p.map((pt): PathPoint => {
          const [x, y] = pt.p;
          const q: Vec2 = swap ? [sign * y + ox, x + oy] : [sign * x + ox, y + oy];
          return { ...pt, p: q };
        });
        const a = playerStats(p);
        const b = playerStats(moved);
        expect(Math.abs(a.distanceM - b.distanceM)).toBeLessThanOrEqual(1e-6 * Math.max(1, a.distanceM));
        if (a.topSpeedMs === null) expect(b.topSpeedMs).toBeNull();
        else expect(Math.abs(a.topSpeedMs - b.topSpeedMs!)).toBeLessThanOrEqual(1e-6);
        expect(b.jumps).toBe(a.jumps);
        expect(b.fastRuns).toBe(a.fastRuns);
      }),
      { numRuns: 300 },
    );
  });

  it("adds up over two stretches with a long gap between them", () => {
    // A player unmapped for a while (out of the picture, an unmapped stretch) and back: no ground or time is
    // counted across the gap, so the numbers are those of the two stretches added up. A gap the median
    // window (2 x MAX_STEP_GAP_SEC) cannot reach across: 1.3 s or more.
    fc.assert(
      fc.property(path, path, fc.integer({ min: 1300, max: 60_000 }), (a, b, gapMs) => {
        fc.pre(a.length > 0 && b.length > 0);
        const start = a.at(-1)!.t + gapMs / 1000 - b[0]!.t;
        const later = b.map((pt) => ({ ...pt, t: pt.t + start }));
        const whole = playerStats([...a, ...later]);
        const sa = playerStats(a);
        const sb = playerStats(later);
        expect(near(whole.distanceM, sa.distanceM + sb.distanceM)).toBe(true);
        expect(near(whole.mappedSec, sa.mappedSec + sb.mappedSec)).toBe(true);
        expect(near(whole.coarseSec, sa.coarseSec + sb.coarseSec)).toBe(true);
        expect(whole.fastRuns).toBe(sa.fastRuns + sb.fastRuns);
        const tops = [sa.topSpeedMs, sb.topSpeedMs].filter((v): v is number => v !== null);
        if (!tops.length) expect(whole.topSpeedMs).toBeNull();
        else expect(near(whole.topSpeedMs!, Math.max(...tops))).toBe(true);
        // A jump across the gap (back faster than anyone runs) is counted once more, and nothing else is.
        const across = Math.hypot(later[0]!.p[0] - a.at(-1)!.p[0], later[0]!.p[1] - a.at(-1)!.p[1]) / (gapMs / 1000) > MAX_SPEED_MS;
        expect(whole.jumps).toBe(sa.jumps + sb.jumps + (across ? 1 : 0));
      }),
      { numRuns: 300 },
    );
  });

  // COUNTEREXAMPLE (minor). "Gaps longer than MAX_STEP_GAP_SEC split a path: no distance is counted across them",
  // but the median of 5 in `smoothPath` reaches 2 x MAX_STEP_GAP_SEC (1.2 s) and so across a gap of 0.6 to 1.2 s.
  // Where a stretch has only a sample or two near the gap, the far side's position wins the median and turns
  // into a step under MAX_SPEED_MS that is counted. Minimal: standing at (50, 10) seen at 0.5 s and 1.0 s, then
  // (gap of 1 s) standing at (50, 15) from 2.0 s: 2.5 m of the 5 m moved unseen is counted, though each stretch
  // alone reads 0 m. Over 20,000 random pairs the extra reached 6 m and stayed within the straight step across
  // the gap (to 0.25 m), so it is unseen running counted in part, not running made up; what it breaks is that
  // the number depends on whether a dropout of 0.6 to 1.2 s happens to leave one or two samples beside it.
  it.fails("adds up over two stretches with any gap longer than MAX_STEP_GAP_SEC between them", () => {
    const still = (t: number, y: number): PathPoint => ({ t, p: [50, y] });
    const minimal: [PathPoint[], PathPoint[], number] = [[still(0.5, 10), still(1, 10)], [still(0, 15), still(0.067, 15), still(0.134, 15)], 1000];
    fc.assert(
      fc.property(path, path, fc.integer({ min: 601, max: 1300 }), (a, b, gapMs) => {
        fc.pre(a.length > 0 && b.length > 0);
        const start = a.at(-1)!.t + gapMs / 1000 - b[0]!.t;
        const later = b.map((pt) => ({ ...pt, t: pt.t + start }));
        expect(near(playerStats([...a, ...later]).distanceM, playerStats(a).distanceM + playerStats(later).distanceM)).toBe(true);
      }),
      { examples: [minimal], numRuns: 300 },
    );
  });

  it("reads no speed where the ground is too coarse to read one", () => {
    fc.assert(
      fc.property(path, (p) => {
        const coarse = p.map((pt) => ({ ...pt, res: MAX_SPEED_RES_M * 2 }));
        const s = playerStats(coarse);
        expect(s.topSpeedMs).toBeNull();
        expect(s.fastRuns).toBe(0);
        expect(near(s.coarseSec, s.mappedSec)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });
});

describe("smoothPath", () => {
  it("keeps every sample's time, and a player standing still where they stand", () => {
    fc.assert(
      fc.property(path, fc.integer({ min: -50, max: 150 }), (p, at) => {
        const still = p.map((pt) => ({ ...pt, p: [at, at / 3] as Vec2 }));
        const s = smoothPath(still);
        expect(s.map((pt) => pt.t)).toEqual(p.map((pt) => pt.t));
        for (const pt of s) {
          expect(Math.abs(pt.p[0] - at)).toBeLessThan(1e-9);
          expect(Math.abs(pt.p[1] - at / 3)).toBeLessThan(1e-9);
        }
      }),
      { numRuns: 200 },
    );
  });
});

describe("hullArea", () => {
  /** Independent gift wrap: twice the area by the shoelace over the hull walked point to point. */
  function referenceArea(points: Vec2[]): number {
    const pts = [...new Map(points.map((p) => [`${p[0]},${p[1]}`, p])).values()];
    if (pts.length < 3) return 0;
    const cross = (o: Vec2, a: Vec2, b: Vec2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const start = pts.reduce((m, p) => (p[0] < m[0] || (p[0] === m[0] && p[1] < m[1]) ? p : m));
    const hull: Vec2[] = [];
    let cur = start;
    do {
      hull.push(cur);
      let next = pts[0] === cur ? pts[1]! : pts[0]!;
      for (const p of pts) {
        if (p === cur) continue;
        const c = cross(cur, next, p);
        const farther = (q: Vec2) => (q[0] - cur[0]) ** 2 + (q[1] - cur[1]) ** 2;
        if (c < 0 || (c === 0 && farther(p) > farther(next))) next = p;
      }
      cur = next;
    } while (cur !== start && hull.length <= pts.length);
    let a = 0;
    for (let k = 0; k < hull.length; k++) {
      const p = hull[k]!;
      const q = hull[(k + 1) % hull.length]!;
      a += p[0] * q[1] - q[0] * p[1];
    }
    return Math.abs(a) / 2;
  }

  it("is the convex hull's area for every set of points on a 4 x 4 grid (all 65,536 sets)", () => {
    // Exhaustive: every subset of a 4 x 4 lattice, collinear rows, columns and diagonals included.
    const grid: Vec2[] = [];
    for (let x = 0; x < 4; x++) for (let y = 0; y < 4; y++) grid.push([x * 3, y * 2]);
    for (let mask = 0; mask < 1 << grid.length; mask++) {
      const pts = grid.filter((_, k) => mask & (1 << k));
      const got = hullArea(pts);
      const want = referenceArea(pts);
      if (got !== want) expect({ pts, got }).toEqual({ pts, got: want });
    }
  });

  it("does not depend on the order of the points or a repeated point", () => {
    const pt = fc.tuple(fc.integer({ min: 0, max: 100 }), fc.integer({ min: 0, max: 37 })) as fc.Arbitrary<Vec2>;
    fc.assert(
      fc.property(fc.array(pt, { maxLength: 14 }), fc.nat(), (pts, r) => {
        const turned = [...pts.slice(r % Math.max(1, pts.length)), ...pts.slice(0, r % Math.max(1, pts.length))].reverse();
        expect(hullArea([...turned, ...pts.slice(0, 2)])).toBe(hullArea(pts));
      }),
      { numRuns: 500 },
    );
  });
});

describe("spaceControl", () => {
  it("shares the whole field between the two teams, or says nothing when a team is missing", () => {
    const player = fc.record({
      team: fc.constantFrom("A" as const, "B" as const),
      at: fc.tuple(fc.integer({ min: -10, max: 110 }), fc.integer({ min: -10, max: 47 })) as fc.Arbitrary<Vec2>,
    });
    fc.assert(
      fc.property(fc.array(player, { maxLength: 14 }), (players) => {
        const c = spaceControl(FIELDS.wfdf, players);
        const both = players.some((p) => p.team === "A") && players.some((p) => p.team === "B");
        if (!both) {
          expect(c).toBeNull();
          return;
        }
        expect(c!.A).toBeGreaterThanOrEqual(0);
        expect(c!.B).toBeGreaterThanOrEqual(0);
        expect(near(c!.A + c!.B, 1)).toBe(true);
      }),
      { numRuns: 60 },
    );
  });
});
