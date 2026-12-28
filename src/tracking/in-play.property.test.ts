import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { FIELDS, type FrameMapping } from "./field";
import { DEEP_M, inPlayByFrame, insideBy } from "./in-play";
import type { TrackingFrame } from "./schema";

// Property tests for bugs fixed in who counts as on the field. A top-down view of a 100 x 37 m field, frame
// (0..1) to metres, as in in-play.test.ts.

const FIELD = FIELDS.wfdf;
const MAP: FrameMapping = { homography: [100, 0, 0, 0, 37, 0, 0, 0, 1], anchorId: "a", carrySec: 0 };
const W = 0.01;
const H = 0.04;
const STEP_SEC = 0.5;

const box = (trackId: number, x: number, y: number) => ({
  track_id: trackId,
  box: [x / FIELD.length - W / 2, y / FIELD.width - H, W, H] as [number, number, number, number],
  conf: 0.9,
});

interface Person {
  id: number;
  /** Feet in metres at each frame the person is in. */
  path: [number, number][];
  from: number;
}

function film(people: Person[], frames: number): TrackingFrame[] {
  return Array.from({ length: frames }, (_, i) => ({
    i,
    t: i * STEP_SEC,
    dets: people.flatMap((p) => {
      const at = p.path[i - p.from];
      return at ? [box(p.id, at[0], at[1])] : [];
    }),
  })) as TrackingFrame[];
}

const FRAMES = 60;

/** Someone playing: anywhere well inside the lines. */
const onField = fc.array(fc.tuple(fc.double({ min: 5, max: 95, noNaN: true }), fc.double({ min: 5, max: 32, noNaN: true })), { minLength: 1, maxLength: FRAMES, size: "max" });

/** Someone on the sideline: along any line, from well outside it to a step or two inside the paint, never deep. */
const onSideline = fc.array(
  fc.record({
    line: fc.constantFrom("near", "far", "left", "right"),
    along: fc.double({ min: 0, max: 1, noNaN: true }),
    inside: fc.double({ min: -6, max: DEEP_M - 0.1, noNaN: true }),
  }),
  { minLength: 1, maxLength: FRAMES, size: "max" },
).map((steps) =>
  steps.map(({ line, along, inside }): [number, number] => {
    if (line === "near") return [along * FIELD.length, inside];
    if (line === "far") return [along * FIELD.length, FIELD.width - inside];
    if (line === "left") return [inside, along * FIELD.width];
    return [FIELD.length - inside, along * FIELD.width];
  }),
);

const people = (paths: fc.Arbitrary<[number, number][]>, firstId: number, max: number) =>
  fc.array(fc.tuple(paths, fc.integer({ min: 0, max: FRAMES - 1 })), { maxLength: max }).map((list) => list.map(([path, from], k): Person => ({ id: firstId + k, path, from })));

describe("the sideline crowd", () => {
  // 73919de: subs standing on the paint or a step inside it were tracked as players (a mapping is often a metre
  // or two off). Whoever never gets well onto the field is never in play, whatever the players do.
  it("is never in play, however long it stands on or just inside a line", () => {
    fc.assert(
      fc.property(people(onField, 1, 8), people(onSideline, 100, 8), (players, crowd) => {
        for (const c of crowd) for (const at of c.path) expect(insideBy(FIELD, at)).toBeLessThan(DEEP_M);
        const frames = film([...players, ...crowd], FRAMES);
        const result = inPlayByFrame(frames, frames.map(() => MAP), () => FIELD);
        for (const set of result) for (const c of crowd) expect(set!.has(c.id)).toBe(false);
      }),
    );
  });
});

describe("the places on the field", () => {
  const cast = fc.record({
    players: fc.array(
      fc.record({
        path: onField,
        from: fc.integer({ min: 0, max: FRAMES - 1 }),
        team: fc.constantFrom("A", "B", null),
        named: fc.boolean(),
        hidden: fc.boolean(),
      }),
      { maxLength: 24, size: "max" },
    ),
    mapped: fc.array(fc.boolean(), { minLength: FRAMES, maxLength: FRAMES }),
    cuts: fc.uniqueArray(fc.integer({ min: 1, max: FRAMES - 1 }), { maxLength: 3 }),
    places: fc.constantFrom(2, 4, 6, 14),
    shirts: fc.boolean(),
  });

  // 9657aee: only our players are named, and named players were kept first, so ours on the sideline took the
  // other team's places; each side now keeps its own half. With the cap's own rules (22a70d5): at most 14,
  // named players first when shirts are not known, hidden people never, and a frame with no field mapping
  // cannot be judged.
  it("never hold more than the cap or a hidden person; past the cap each team keeps its half, and a team that fits keeps everyone", () => {
    fc.assert(
      fc.property(cast, ({ players, mapped, cuts, places, shirts }) => {
        const list = players.map((p, k): Person => ({ id: k + 1, path: p.path, from: p.from }));
        const frames = film(list, FRAMES);
        const mappings = mapped.map((m) => (m ? MAP : null));
        const options = {
          hidden: new Set(players.flatMap((p, k) => (p.hidden ? [k + 1] : []))),
          named: new Set(players.flatMap((p, k) => (p.named ? [k + 1] : []))),
          sceneCuts: cuts.map((c) => c * STEP_SEC - 0.25),
          ...(shirts ? { teams: new Map(players.map((p, k) => [k + 1, p.team])) } : {}),
        };
        const result = inPlayByFrame(frames, mappings, () => FIELD, { ...options, maxOnField: places });
        const uncapped = inPlayByFrame(frames, mappings, () => FIELD, { ...options, maxOnField: Infinity });
        result.forEach((set, k) => {
          if (!mapped[k]) return expect(set).toBeNull();
          expect(set!.size).toBeLessThanOrEqual(places);
          for (const id of set!) {
            expect(options.hidden.has(id)).toBe(false);
            expect(uncapped[k]!.has(id)).toBe(true);
          }
          if (!shirts) {
            // Without shirts our named players come first: one is never pushed off while an unnamed person stays.
            const left = [...uncapped[k]!].filter((id) => !set!.has(id));
            if (left.some((id) => options.named.has(id))) expect([...set!].every((id) => options.named.has(id))).toBe(true);
            return;
          }
          for (const team of ["A", "B"]) {
            const kept = [...set!].filter((id) => players[id - 1]!.team === team);
            const there = [...uncapped[k]!].filter((id) => players[id - 1]!.team === team);
            // With room for everyone nobody is pushed off; past the cap each side keeps its own half.
            if (uncapped[k]!.size > places) expect(kept.length).toBeLessThanOrEqual(places / 2);
            if (there.length <= places / 2) expect(kept.length).toBe(there.length);
          }
        });
      }),
    );
  });
});
