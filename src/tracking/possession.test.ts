import { describe, expect, it } from "vitest";
import type { Vec2 } from "./field";
import type { TimedPoint } from "./cut-timing";
import { holdsOf, leadAt, pointsOf, possessionInPoint, type PossessionThrow } from "./possession";

const NOBODY = { A: null, B: null };
const spread = (x: number) => Array.from({ length: 12 }, (_, k) => ({ team: k % 2 ? ("A" as const) : ("B" as const), at: [x + (k % 3), 4 + k * 2.5] as Vec2 }));

function thrown(flightId: number, over: Partial<PossessionThrow> = {}): PossessionThrow {
  return {
    flightId,
    startT: flightId * 5,
    endT: flightId * 5 + 1,
    from: [40, 18],
    to: [45, 18],
    throwerTeam: null,
    receiverTeam: null,
    throwerBy: NOBODY,
    receiverBy: NOBODY,
    players: spread(60),
    pull: false,
    ...over,
  };
}

describe("possessionInPoint", () => {
  it("outvotes one misread receiver with the rest of the point", () => {
    const calls = possessionInPoint([1, 2, 3, 4].map((id) => thrown(id, { receiverTeam: id === 3 ? "B" : "A" })));
    expect(calls.map((c) => c.team)).toEqual(["A", "A", "A", "A"]);
    expect(calls.every((c) => c.attacks === "B")).toBe(true); // everyone stands toward end B
  });

  it("reads a turnover from the players standing on the other side of the disc", () => {
    const calls = possessionInPoint([
      ...[1, 2, 3].map((id) => thrown(id, { receiverTeam: "A", lead: 0.1 })),
      ...[4, 5, 6].map((id) => thrown(id, { receiverTeam: "B", lead: -0.1, players: spread(15) })),
    ]);
    expect(calls.map((c) => `${c.team}>${c.attacks}`)).toEqual(["A>B", "A>B", "A>B", "B>A", "B>A", "B>A"]);
  });

  it("gives the disc to the other team after a pull, the line beside the disc being the one that pulled", () => {
    const line = Array.from({ length: 7 }, (_, k) => ({ team: "B" as const, at: [80, 4 + k * 4] as Vec2 }));
    const far = Array.from({ length: 7 }, (_, k) => ({ team: "A" as const, at: [15, 4 + k * 4] as Vec2 }));
    const [pull, next] = possessionInPoint([thrown(1, { pull: true, from: [78, 18], to: [12, 18], players: [...line, ...far] }), thrown(2, { from: [15, 18], players: spread(35) })]);
    expect(pull).toMatchObject({ team: "B", attacks: "A" });
    expect(next).toMatchObject({ team: "A", attacks: "B" });
  });

  it("is unsure with nothing to go on, and takes the coach's word over every clue", () => {
    expect(possessionInPoint([thrown(1, { players: [] })])[0]!.sure).toBeLessThan(0.6);
    const told = possessionInPoint([1, 2, 3].map((id) => thrown(id, { receiverTeam: "A", lead: 0.1, coach: id === 2 ? "B" : null })));
    expect(told[1]!.team).toBe("B");
  });
});

describe("leadAt", () => {
  // Two runners side by side, one making each move half a second after the other.
  const path = (delay: number, y: number): TimedPoint[][] => [
    Array.from({ length: 150 }, (_, k) => ({ t: k / 10, p: [30 + 4 * Math.sin((k / 10 - delay) * 1.5), y] as Vec2 })),
  ];
  it("says who moves first", () => {
    const teams = new Map([[1, "A" as const], [2, "B" as const]]);
    expect(leadAt(new Map([[1, path(0, 10)], [2, path(0.5, 11)]]), teams, 8)).toBeGreaterThan(0.04);
    expect(leadAt(new Map([[1, path(0.5, 10)], [2, path(0, 11)]]), teams, 8)).toBeLessThan(-0.04);
  });
  it("says nothing with no pair close together", () => {
    const teams = new Map([[1, "A" as const], [2, "B" as const]]);
    expect(leadAt(new Map([[1, path(0, 5)], [2, path(0.5, 30)]]), teams, 8)).toBeNull();
  });
});

describe("pointsOf and holdsOf", () => {
  it("starts a point at a pull and at a break, and takes a point's first long throw for its pull", () => {
    const points = pointsOf([thrown(1), thrown(2), thrown(3, { from: [80, 5], to: [15, 20] }), thrown(4)], [12]);
    expect(points.map((p) => p.map((t) => t.flightId))).toEqual([[1, 2], [3, 4]]);
    expect(points[1]![0]!.pull).toBe(true);
  });

  it("holds from the catch when the next throw starts there, else only just before the release", () => {
    const point = [thrown(1), thrown(2, { from: [46, 19] }), thrown(3, { from: [80, 2] })];
    const calls = new Map(point.map((t) => [t.flightId, { flightId: t.flightId, startT: t.startT, endT: t.endT, team: "A" as const, attacks: "B" as const, sure: 1 }]));
    expect(holdsOf(point, calls).map((h) => [h.fromT, h.toT])).toEqual([[3, 5], [6, 10], [13, 15]]);
  });
});
