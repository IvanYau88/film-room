import { describe, expect, it } from "vitest";
import type { Vec2 } from "./field";
import { clogs, options, stackAt, stackOf, turned, unlike, type Moment, type Spot } from "./tactics";

const FIELD = { length: 100, width: 36 };
const spots = (at: Vec2[], from = 1, v: Vec2 = [0, 0]): Spot[] => at.map((p, k) => ({ trackId: from + k, at: p, v }));
const moment = (offence: Spot[], defence: Spot[] = [], t = 0): Moment => ({ t, disc: [30, 18], holder: null, offence, defence });

describe("stackAt", () => {
  it("names a vert stack and measures it, with a reset and one cutter out of it", () => {
    const s = stackAt(moment(spots([[40, 18], [43, 17.5], [46, 18.5], [49, 18], [42, 30], [28, 24]])), FIELD);
    expect(s).toMatchObject({ kind: "vert", trackIds: [1, 2, 3, 4], gaps: [3, 3, 3], front: 10 });
  });
  it("tells a side stack, a ho and a split from a vert", () => {
    expect(stackAt(moment(spots([[40, 4], [43, 5], [46, 4], [49, 5]])), FIELD).kind).toBe("side");
    expect(stackAt(moment(spots([[42, 4], [44, 13], [43, 23], [41, 32]])), FIELD).kind).toBe("ho");
    expect(stackAt(moment(spots([[38, 3], [50, 6], [40, 30], [52, 33]])), FIELD).kind).toBe("split");
  });
  it("names nothing when the cutters are scattered or too few", () => {
    expect(stackAt(moment(spots([[38, 3], [60, 15], [45, 24], [70, 33]])), FIELD).kind).toBe("none");
    expect(stackAt(moment(spots([[40, 18], [43, 18], [46, 18]])), FIELD).kind).toBe("none");
  });
  it("needs a set to last most of the hold", () => {
    const vert = moment(spots([[40, 18], [43, 18], [46, 18], [49, 18]]));
    const none = moment(spots([[38, 3], [60, 15], [45, 24], [70, 33]]));
    expect(stackOf([vert, vert, none], FIELD).kind).toBe("vert");
    expect(stackOf([vert, none, none], FIELD).kind).toBe("none");
  });
});

describe("clogs", () => {
  const over = (blocker: Vec2, v: Vec2 = [0, 0], n = 6) =>
    Array.from({ length: n }, (_, k) => moment([{ trackId: 1, at: [50, 18], v: [-5, 0] }, { trackId: 2, at: blocker, v }], [], k * 0.2));
  it("finds a teammate standing between the disc and the cutter", () => {
    expect(clogs(over([40, 19]))).toEqual([{ cutterId: 1, blockerId: 2, fromT: 0, toT: 1 }]);
  });
  it("leaves out someone beside the lane, behind the cutter, running out of it, or only crossing", () => {
    expect(clogs(over([40, 24]))).toEqual([]);
    expect(clogs(over([56, 18]))).toEqual([]);
    expect(clogs(over([40, 19], [0, 5]))).toEqual([]);
    expect(clogs(over([40, 19], [0, 0], 2))).toEqual([]);
  });
});

describe("options", () => {
  it("puts the player with room ahead of one covered and one with a defender in the lane", () => {
    const m = moment(spots([[45, 18], [45, 30], [45, 5]]), spots([[46, 18], [38, 24], [46, 12]], 10));
    expect(options(m).map((o) => o.trackId)).toEqual([3, 2, 1]);
  });
});

describe("unlike", () => {
  const a = moment(spots([[40, 10], [45, 12]]), spots([[41, 11]], 10));
  it("is nothing for the same picture or its mirror image, and grows with distance", () => {
    const mirror = moment(spots([[40, 26], [45, 24]]), spots([[41, 25]], 10));
    const far = moment(spots([[60, 10], [65, 12]]), spots([[61, 11]], 10));
    expect(unlike(a, a, 36)).toBe(0);
    expect(unlike(a, mirror, 36)).toBe(0);
    expect(unlike(a, far, 36)).toBeCloseTo(20, 0); // closest first, so not always the cheapest pairing
  });
});

it("turns the field so the offence attacks toward larger x", () => {
  expect(turned(FIELD, "B", [10, 4])).toEqual([10, 4]);
  expect(turned(FIELD, "A", [10, 4])).toEqual([90, 32]);
});
