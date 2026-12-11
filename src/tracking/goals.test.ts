import { describe, expect, it } from "vitest";
import { FIELDS } from "./field";
import type { ThrowOnField } from "./field-map";
import { caughtIn, goalStretches, pullFrom } from "./goals";
import type { Throw } from "./throws";

// USA Ultimate: 100.6 m back line to back line, end zones 18.3 m deep, so goal lines at 18.3 and 82.3.
const field = FIELDS.usau;

const onField = (flightId: number, fromX: number, toX: number, nearLanding: number | null = null): ThrowOnField => ({
  flightId,
  m: Math.abs(toX - fromX),
  from: [fromX, 20],
  to: [toX, 20],
  nearLanding,
});

const thrown = (flightId: number, startSec: number, endSec: number, incomplete = false): Throw => ({
  flightId,
  startSec,
  endSec,
  releaseSec: null,
  points: [],
  thrower: { trackId: null, playerId: null },
  throwerCandidates: [],
  throwerPicked: false,
  receiver: { trackId: null, playerId: null },
  receiverPicked: false,
  incomplete,
  nextThrower: null,
});

/** Throws and where each went on the field, from [flightId, start, end, fromX, toX, nearLanding?] rows. */
function film(rows: [number, number, number, number, number, number?][]) {
  return {
    throws: rows.map(([id, s, e]) => thrown(id, s, e)),
    onField: new Map(rows.map(([id, , , a, b, near]) => [id, onField(id, a, b, near ?? null)])),
  };
}

describe("pulls", () => {
  it("is a long throw from near a goal line to a team waiting where it lands", () => {
    expect(pullFrom(field, onField(1, 76, 6, 0.5))).toBe("B");
    expect(pullFrom(field, onField(1, 8, 71, 0.5))).toBe("A");
  });

  it("is not a long throw out of a pinned end zone, with only the runners near where it lands", () => {
    expect(pullFrom(field, onField(1, 83, 31, 0))).toBeNull();
  });

  it("is not a long throw from the middle of the field, or a short one", () => {
    expect(pullFrom(field, onField(1, 50, 95, 0.5))).toBeNull();
    expect(pullFrom(field, onField(1, 80, 40, null))).toBeNull();
  });
});

describe("end zone catches", () => {
  it("counts a catch on or just short of the goal line, where the mapping may be off", () => {
    expect(caughtIn(field, onField(1, 60, 90))).toBe("B");
    expect(caughtIn(field, onField(1, 60, 81.5))).toBe("B");
    expect(caughtIn(field, onField(1, 40, 17))).toBe("A");
    expect(caughtIn(field, onField(1, 30, 70))).toBeNull();
  });
});

describe("goal stretches", () => {
  it("puts a goal in the point before each pull, from the end the pull leaves", () => {
    const { throws, onField: f } = film([
      [1, 100, 101, 50, 64],
      [2, 104, 105, 55, 71],
      [3, 108, 109, 70, 86],
      [4, 120, 124, 76, 6, 0.5],
    ]);
    expect(goalStretches(throws, f, field, [])).toEqual([{ end: "B", from: 100, to: 120, likely: { flightId: 3, at: 109 }, why: "pull" }]);
  });

  it("takes the throw that moved the disc into the end zone, not the toss after the goal", () => {
    // A swing inside the end zone before the goal, the score, then the scorer flipping it aside.
    const { throws, onField: f } = film([
      [1, 100, 101, 86, 86],
      [2, 104, 105, 70, 80],
      [3, 108, 109, 79, 84],
      [4, 112, 113, 83, 85],
      [5, 120, 124, 76, 6, 0.5],
    ]);
    expect(goalStretches(throws, f, field, [])[0]!.likely).toEqual({ flightId: 3, at: 109 });
  });

  it("still names the stretch when the tracker never saw the scoring throw", () => {
    const { throws, onField: f } = film([
      [1, 100, 101, 33, 47],
      [2, 120, 124, 74, 6, 0.5],
    ]);
    expect(goalStretches(throws, f, field, [])).toEqual([{ end: "B", from: 100, to: 120, likely: null, why: "pull" }]);
  });

  it("starts no stretch for the pull that opens a half", () => {
    const { throws, onField: f } = film([[1, 10, 14, 4, 85, 0.5]]);
    expect(goalStretches(throws, f, field, [])).toEqual([]);
  });

  it("puts a goal at a catch in the end zone that the film cuts away from", () => {
    const { throws, onField: f } = film([
      [1, 100, 101, 50, 64],
      [2, 104, 106, 64, 84],
    ]);
    expect(goalStretches(throws, f, field, [108])).toEqual([{ end: "B", from: 104, to: 108, likely: { flightId: 2, at: 106 }, why: "cut" }]);
  });

  it("finds no goal at a catch that play goes on from, or one the coach marked incomplete", () => {
    const { throws, onField: f } = film([
      [1, 104, 106, 64, 84],
      [2, 107, 108, 84, 60],
    ]);
    expect(goalStretches(throws, f, field, [110])).toEqual([]);
    const dropped = [thrown(1, 104, 106, true)];
    expect(goalStretches(dropped, new Map([[1, onField(1, 64, 84)]]), field, [108])).toEqual([]);
  });

  it("finds none on soccer paint, which has no end zones", () => {
    const { throws, onField: f } = film([
      [1, 100, 101, 50, 64],
      [2, 120, 124, 76, 6, 0.5],
    ]);
    expect(goalStretches(throws, f, FIELDS.soccer, [])).toEqual([]);
  });
});
