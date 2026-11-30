import { describe, expect, it } from "vitest";
import type { TrackEnds, TrackLabel } from "./labels";
import { wrongShirts } from "./shirts";

const track = (trackId: number, team: TrackEnds["team"], firstT = 0, lastT = 10): TrackEnds => ({
  trackId,
  firstT,
  lastT,
  firstBox: [0, 0, 0.1, 0.1],
  lastBox: [0, 0, 0.1, 0.1],
  team,
});
const label = (trackId: number, playerId: string, startT = 0, endT = 10): TrackLabel => ({ id: `l${trackId}${startT}`, trackId, playerId, startT, endT });

describe("wrongShirts", () => {
  const whites = Array.from({ length: 10 }, (_, k) => track(k + 1, "A"));
  const named = whites.map((t, k) => label(t.trackId, `p${k}`));

  it("lists names on the other team's shirt when the named team wears one shirt", () => {
    const tracks = [...whites, track(20, "B", 5, 30), track(21, "unknown"), track(22, "B")];
    const labels = [...named, label(20, "rami", 5, 20), label(21, "sam"), label(22, "finn")];
    const out = wrongShirts(tracks, labels, new Set([22]));
    expect(out.teamShirt).toBe("A");
    expect(out.flagged).toEqual([{ playerId: "rami", trackId: 20, startT: 5, endT: 20, fromTrackStart: true, toTrackEnd: false }]);
  });

  it("lists nothing at a practice in mixed clothes, or with too few names", () => {
    const mixed = Array.from({ length: 12 }, (_, k) => track(k + 1, k % 3 ? "A" : "B"));
    expect(wrongShirts(mixed, mixed.map((t) => label(t.trackId, `p${t.trackId}`))).flagged).toEqual([]);
    const few = [track(1, "A"), track(2, "A"), track(3, "B")];
    expect(wrongShirts(few, few.map((t) => label(t.trackId, "x"))).teamShirt).toBeNull();
  });
});
