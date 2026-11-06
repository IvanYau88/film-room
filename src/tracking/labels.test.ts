import { describe, expect, it } from "vitest";
import { labelAt, planLabel, suggestLabels, type Box, type TrackEnds, type TrackLabel } from "./labels";

const label = (id: string, trackId: number, playerId: string, startT: number, endT: number): TrackLabel => ({
  id,
  trackId,
  playerId,
  startT,
  endT,
});

describe("labelAt", () => {
  it("finds the label covering a time on that track only", () => {
    const labels = [label("a", 1, "josh", 0, 10), label("b", 1, "ryan", 10.5, 20), label("c", 2, "ivan", 0, 20)];
    expect(labelAt(labels, 1, 5)?.playerId).toBe("josh");
    expect(labelAt(labels, 1, 15)?.playerId).toBe("ryan");
    expect(labelAt(labels, 1, 10.2)).toBeUndefined();
    expect(labelAt(labels, 3, 5)).toBeUndefined();
  });
});

describe("planLabel", () => {
  it("adds a label to an unlabelled track", () => {
    expect(planLabel([], { startT: 2, endT: 9 }, "josh")).toEqual({
      remove: [],
      update: [],
      add: [{ startT: 2, endT: 9, playerId: "josh" }],
    });
  });

  it("replaces a label it covers and trims ones it overlaps", () => {
    const existing = [label("a", 1, "josh", 0, 4), label("b", 1, "ryan", 4.5, 6), label("c", 1, "ivan", 7, 12)];
    expect(planLabel(existing, { startT: 3, endT: 8 }, "noah")).toEqual({
      remove: ["b"],
      update: [
        { id: "a", startT: 0, endT: 3 },
        { id: "c", startT: 8, endT: 12 },
      ],
      add: [{ startT: 3, endT: 8, playerId: "noah" }],
    });
  });

  it("splits a label to fix a swap in the middle, and clears without adding", () => {
    const existing = [label("a", 1, "josh", 0, 20)];
    expect(planLabel(existing, { startT: 8, endT: 12 }, null)).toEqual({
      remove: [],
      update: [{ id: "a", startT: 0, endT: 8 }],
      add: [{ startT: 12, endT: 20, playerId: "josh" }],
    });
  });

  it("drops leftovers too short to matter", () => {
    const existing = [label("a", 1, "josh", 2.02, 9.99)];
    expect(planLabel(existing, { startT: 2.04, endT: 9.98 }, "ryan").remove).toEqual(["a"]);
  });
});

describe("suggestLabels", () => {
  const box = (x: number, y: number, h = 0.04): Box => [x, y, h / 3, h];
  const track = (trackId: number, firstT: number, lastT: number, first: Box, last: Box): TrackEnds => ({
    trackId,
    firstT,
    lastT,
    firstBox: first,
    lastBox: last,
    team: null,
  });

  it("suggests the player of a labelled track that broke just before, nearby", () => {
    const tracks = [
      track(1, 0, 10, box(0.2, 0.5), box(0.3, 0.5)),
      track(2, 11, 20, box(0.31, 0.51), box(0.4, 0.5)), // starts right where 1 ended
      track(3, 11, 20, box(0.8, 0.2), box(0.8, 0.2)), // far away
    ];
    const s = suggestLabels(tracks, [label("a", 1, "josh", 0, 10)], []);
    expect(s.get(2)).toEqual({ playerId: "josh", fromTrackId: 1 });
    expect(s.has(3)).toBe(false);
    expect(s.has(1)).toBe(false);
  });

  it("picks the closest of two candidates", () => {
    const tracks = [
      track(1, 0, 10, box(0.2, 0.5), box(0.3, 0.5)),
      track(2, 0, 10, box(0.4, 0.5), box(0.36, 0.5)),
      track(3, 10.5, 20, box(0.355, 0.5), box(0.4, 0.5)),
    ];
    const labels = [label("a", 1, "josh", 0, 10), label("b", 2, "ryan", 0, 10)];
    expect(suggestLabels(tracks, labels, []).get(3)?.playerId).toBe("ryan");
  });

  it("does not suggest across a scene cut, after a long gap, or a player already placed", () => {
    const a = track(1, 0, 10, box(0.2, 0.5), box(0.3, 0.5));
    const b = track(2, 11, 20, box(0.3, 0.5), box(0.4, 0.5));
    const labels = [label("a", 1, "josh", 0, 10)];
    expect(suggestLabels([a, b], labels, [10.5]).size).toBe(0);
    expect(suggestLabels([a, { ...b, firstT: 15 }], labels, []).size).toBe(0);
    const other = track(3, 9, 30, box(0.7, 0.5), box(0.7, 0.5));
    expect(suggestLabels([a, b, other], [...labels, label("c", 3, "josh", 10.5, 30)], []).has(2)).toBe(false);
  });

  it("skips tracks that already have a label where they start", () => {
    const tracks = [track(1, 0, 10, box(0.2, 0.5), box(0.3, 0.5)), track(2, 11, 20, box(0.3, 0.5), box(0.4, 0.5))];
    const labels = [label("a", 1, "josh", 0, 10), label("b", 2, "ryan", 11, 20)];
    expect(suggestLabels(tracks, labels, []).size).toBe(0);
  });
});
