import { describe, expect, it } from "vitest";
import { clearSpans, exclusiveName, proposeFix, SURE_MARGIN } from "./conflict-fix";
import { nameConflicts } from "./conflicts";
import type { TrackEnds, TrackLabel } from "./labels";

const label = (trackId: number, playerId: string, startT: number, endT: number): TrackLabel => ({
  id: `${trackId}:${startT}`,
  trackId,
  playerId,
  startT,
  endT,
});
const track = (trackId: number, firstT: number, lastT: number, look: number[], ends: Partial<TrackEnds> = {}): TrackEnds => ({
  trackId,
  firstT,
  lastT,
  firstBox: [0.1, 0.1, 0.02, 0.05],
  lastBox: [0.1, 0.1, 0.02, 0.05],
  look,
  team: "A",
  ...ends,
});
// Distances near what the worker gives for the same player (about 2.7) and for two people (about 6).
const RED = Array.from({ length: 16 }, (_, i) => (i === 0 ? 5 : 0));
const BLUE = Array.from({ length: 16 }, (_, i) => (i === 1 ? 5 : 0));

describe("exclusiveName", () => {
  const others = [label(2, "x", 5, 20)];
  it("takes the name off the other box where the coach is looking", () => {
    const { range, clears } = exclusiveName(others, new Set(), 1, "x", { startT: 0, endT: 10 }, 8);
    expect(range).toEqual({ startT: 0, endT: 10 });
    expect(clears).toEqual([{ trackId: 2, startT: 5, endT: 10 }]);
  });
  it("stops a whole-track name short of a clash away from where the coach is looking", () => {
    const { range, clears } = exclusiveName(others, new Set(), 1, "x", { startT: 0, endT: 10 }, 2);
    expect(range).toEqual({ startT: 0, endT: 5 });
    expect(clears).toEqual([]);
  });
  it("ignores hidden tracks and other players", () => {
    expect(exclusiveName([label(2, "x", 0, 20), label(3, "y", 0, 20)], new Set([2]), 1, "x", { startT: 0, endT: 10 }, 5).clears).toEqual([]);
  });
  it("never leaves the player on two boxes", () => {
    const labels = [label(2, "x", 0, 4), label(3, "x", 6, 9), label(4, "x", 12, 30)];
    for (const at of [1, 5, 7, 11, 15]) {
      const { range, clears } = exclusiveName(labels, new Set(), 1, "x", { startT: 0, endT: 20 }, at);
      const left = labels.flatMap((l) => {
        const c = clears.find((s) => s.trackId === l.trackId);
        if (!c) return [l];
        return [l.startT < c.startT ? { ...l, endT: c.startT } : null, l.endT > c.endT ? { ...l, startT: c.endT } : null].filter(
          (x): x is TrackLabel => x !== null,
        );
      });
      expect(nameConflicts([...left, label(1, "x", range.startT, range.endT)])).toEqual([]);
      expect(range.startT <= at && at <= range.endT).toBe(true);
    }
  });
});

describe("clearSpans", () => {
  it("clears only the clash, taking a leftover shorter than a second along", () => {
    const labels = [label(1, "x", 0, 20), label(1, "y", 20, 30)];
    expect(clearSpans(labels, 1, "x", 5, 10)).toEqual([{ trackId: 1, startT: 5, endT: 10 }]);
    expect(clearSpans(labels, 1, "x", 5, 19.5)).toEqual([{ trackId: 1, startT: 5, endT: 20 }]);
    expect(clearSpans(labels, 1, "x", 0.4, 3)).toEqual([{ trackId: 1, startT: 0, endT: 3 }]);
  });
});

describe("proposeFix", () => {
  // X wears red on three other named tracks. Track 10 was X, then jumped to a blue player at 20 s (its last
  // look is blue); track 11 is the tracker's restart on X.
  const tracks = [
    track(1, 0, 5, RED),
    track(2, 40, 50, RED),
    track(3, 60, 70, RED),
    track(10, 10, 30, RED, { firstLook: RED, lastLook: BLUE }),
    track(11, 20, 45, RED, { firstLook: RED, lastLook: RED }),
    track(12, 20, 25, BLUE),
  ];
  const byId = new Map(tracks.map((t) => [t.trackId, t]));
  const base = [label(1, "x", 0, 5), label(2, "x", 46, 50), label(3, "x", 60, 70)];

  it("keeps the name on the box that looks like the player and clears the other over the clash only", () => {
    const labels = [...base, label(10, "x", 10, 30), label(11, "x", 20, 45)];
    const [c] = nameConflicts(labels);
    const fix = proposeFix(c!, byId, labels)!;
    expect(fix.keeper).toBe(11);
    expect(fix.loser).toBe(10);
    expect(fix.clears).toEqual([{ trackId: 10, startT: 20, endT: 30 }]);
    expect(fix.margin!).toBeGreaterThanOrEqual(SURE_MARGIN);
    expect(fix.sure).toBe(true);
  });

  it("is not sure without enough of the player's other tracks to know their look", () => {
    const labels = [label(1, "x", 0, 5), label(10, "x", 10, 30), label(11, "x", 20, 45)];
    const fix = proposeFix(nameConflicts(labels)[0]!, byId, labels)!;
    expect(fix.sure).toBe(false);
  });

  it("is not sure when both boxes look alike", () => {
    const labels = [...base, label(11, "x", 20, 45), label(13, "x", 21, 40)];
    const fix = proposeFix(nameConflicts(labels)[0]!, new Map([...byId, [13, track(13, 21, 40, RED)]]), labels)!;
    expect(fix.sure).toBe(false);
  });
});
