import { describe, expect, it } from "vitest";
import type { TrackEnds, TrackLabel } from "./labels";
import { oddNames } from "./odd-names";

const track = (trackId: number, look: number[], firstT = trackId * 10): TrackEnds => ({
  trackId,
  firstT,
  lastT: firstT + 8,
  firstBox: [0, 0, 0.1, 0.1],
  lastBox: [0, 0, 0.1, 0.1],
  team: null,
  look,
});
const label = (t: TrackEnds, playerId: string): TrackLabel => ({ id: `l${t.trackId}`, trackId: t.trackId, playerId, startT: t.firstT, endT: t.lastT });

describe("oddNames", () => {
  const karan = [1, 2, 3, 4].map((k) => track(k, [0 + k * 0.01, 0]));
  const andy = [5, 6, 7].map((k) => track(k, [5 + k * 0.01, 0]));
  const wrong = track(8, [5.05, 0.1]); // named Karan, looks like Andy

  it("lists a name that looks much more like another player, with that player", () => {
    const labels = [...karan.map((t) => label(t, "karan")), ...andy.map((t) => label(t, "andy")), label(wrong, "karan")];
    const out = oddNames([...karan, ...andy, wrong], labels);
    expect(out.map((o) => [o.trackId, o.playerId, o.likePlayerId])).toEqual([[8, "karan", "andy"]]);
    expect(out[0]).toMatchObject({ fromTrackStart: true, toTrackEnd: true });
    expect(out[0]!.ratio).toBeGreaterThan(10);
  });

  it("does not ask again about a name the coach confirmed", () => {
    const labels = [...karan.map((t) => label(t, "karan")), ...andy.map((t) => label(t, "andy")), label(wrong, "karan")];
    expect(oddNames([...karan, ...andy, wrong], labels, new Set(), [{ trackId: 8, playerId: "karan" }])).toEqual([]);
    // Renamed since: a different name on the track is asked about again.
    const renamed = [...labels.slice(0, -1), label(wrong, "zach")];
    expect(oddNames([...karan, ...andy, wrong], renamed, new Set(), [{ trackId: 8, playerId: "karan" }])).toEqual([]);
  });

  it("leaves out hidden tracks and players with too few named tracks", () => {
    const labels = [...karan.map((t) => label(t, "karan")), ...andy.map((t) => label(t, "andy")), label(wrong, "karan")];
    expect(oddNames([...karan, ...andy, wrong], labels, new Set([8]))).toEqual([]);
    // Karan named on only two tracks: too few to compare.
    expect(oddNames([karan[0]!, ...andy, wrong], labels.filter((l) => ![2, 3, 4].includes(l.trackId)))).toEqual([]);
  });
});
