import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { tracksInArea, type Area } from "./area-hide";
import type { TrackingFrame } from "./schema";

// Property tests for Hide area (2214e20): one drag hides the people who stay in that patch through the shot,
// carried through the drone's motion "never across a cut", and never a named track.

const W = 0.01;
const H = 0.04;
/** A box whose feet are at this point of the picture (0..1). */
const feetAt = (trackId: number, x: number, y: number) => ({ track_id: trackId, box: [x - W / 2, y - H, W, H], conf: 0.9 });

describe("Hide area", () => {
  const area = fc
    .tuple(fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }))
    .map(([a, b, c, d]): Area => ({ x1: Math.min(a, c), x2: Math.max(a, c), y1: Math.min(b, d), y2: Math.max(b, d) }));
  const person = fc.record({
    spots: fc.array(fc.tuple(fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true })), { minLength: 1, maxLength: 20 }),
    from: fc.integer({ min: 0, max: 19 }),
    named: fc.boolean(),
  }) as fc.Arbitrary<Person>;

  type Person = { spots: [number, number][]; from: number; named: boolean };

  /** Hides a named track never, anyone only seen in another shot never, and whoever stands in the patch all shot. */
  function expectOwnShotOnly(people: Person[], patch: Area, atFrame: number, cutFrame: number) {
    const frames = Array.from({ length: 20 }, (_, i) => ({
      i,
      t: i / 10,
      dets: people.flatMap((p, k) => {
        const spot = p.spots[i - p.from];
        return spot ? [feetAt(k + 1, spot[0], spot[1])] : [];
      }),
    })) as TrackingFrame[];
    const cut = cutFrame / 10;
    const named = new Set(people.flatMap((p, k) => (p.named ? [k + 1] : [])));
    const hidden = tracksInArea(frames, patch, atFrame / 10, [cut], named);
    const sameShot = (i: number) => i / 10 >= cut === atFrame / 10 >= cut;
    people.forEach((p, k) => {
      const seen = p.spots.map((spot, n) => ({ i: p.from + n, spot })).filter((s) => s.i < 20);
      const inPatch = seen.filter((s) => sameShot(s.i) && s.spot[0] >= patch.x1 + 1e-9 && s.spot[0] <= patch.x2 - 1e-9 && s.spot[1] >= patch.y1 + 1e-9 && s.spot[1] <= patch.y2 - 1e-9);
      const maybeInPatch = seen.filter((s) => sameShot(s.i) && s.spot[0] >= patch.x1 - 1e-9 && s.spot[0] <= patch.x2 + 1e-9 && s.spot[1] >= patch.y1 - 1e-9 && s.spot[1] <= patch.y2 + 1e-9);
      const isHidden = hidden.includes(k + 1);
      if (p.named) expect(isHidden).toBe(false);
      if (seen.length && maybeInPatch.length === 0) expect(isHidden).toBe(false);
      if (!p.named && seen.length && inPatch.length === seen.length) expect(isHidden).toBe(true);
    });
  }

  /** Frames between the drag and the cut, either side. */
  const clearOfCut = (atFrame: number, cutFrame: number) => (atFrame < cutFrame ? cutFrame - 1 - atFrame : atFrame - cutFrame);

  it("never hides a named track or anyone in another shot, and hides whoever stands in the patch all shot", () => {
    fc.assert(
      fc.property(fc.array(person, { minLength: 1, maxLength: 8 }), area, fc.integer({ min: 0, max: 19 }), fc.integer({ min: 1, max: 19 }), (people, patch, atFrame, cutFrame) => {
        // The drag a few frames clear of the cut; right at a cut is the failing case below.
        fc.pre(clearOfCut(atFrame, cutFrame) >= 3);
        expectOwnShotOnly(people, patch, atFrame, cutFrame);
      }),
    );
  });

  // Found by this property, not fixed here: the patch is carried by carryAnchors, which also gives an anchor
  // within 0.2 s of a cut to the shot across it (the failing case in field.property.test.ts). The hidden route
  // loads the shot's frames up to and including the cut, so a drag in the last 0.2 s before a cut also judges the
  // next shot's first frame: a person seen only there, standing where the patch was, is hidden as Not a player.
  // Shrunk counterexample: a drag at 0.9 s over the whole picture, a cut at 1.0 s, someone seen only at 1.0 s.
  // Flip to `it` once carryAnchors keeps an anchor to its own shot.
  it.fails("never hides anyone seen only in the next shot, however close to the cut the drag is", () => {
    const example: [Person[], Area, number, number] = [[{ spots: [[0.5, 0.5]], from: 10, named: false }], { x1: 0, y1: 0, x2: 1, y2: 1 }, 9, 10];
    fc.assert(
      fc.property(fc.array(person, { minLength: 1, maxLength: 8 }), area, fc.integer({ min: 0, max: 19 }), fc.integer({ min: 1, max: 19 }), expectOwnShotOnly),
      { examples: [example] },
    );
  });
});
