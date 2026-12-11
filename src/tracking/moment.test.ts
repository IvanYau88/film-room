import { describe, expect, it } from "vitest";
import type { Box, TrackEnds } from "./labels";
import { DEFAULT_LINKS } from "./links";
import { NUMBER_LOG_ODDS, proposeMoment, type MomentInput } from "./moment";

const box = (cx: number): Box => [cx - 0.01, 0.4, 0.02, 0.1];
const track = (trackId: number, firstT: number, lastT: number, cx: number): TrackEnds => ({
  trackId,
  firstT,
  lastT,
  firstBox: box(cx),
  lastBox: box(cx),
  lastVel: [0, 0],
  team: null,
});

describe("proposeMoment", () => {
  const tracks = [track(1, 0, 10, 0.2), track(2, 0, 10, 0.5), track(3, 0, 10, 0.8), track(4, 20, 30, 0.5)];
  const input: MomentInput = {
    tracks,
    allTracks: tracks,
    named: [],
    ourPlayers: new Set(["ana"]),
    opponentTracks: [],
    playerLooks: new Map(),
    playerTeams: new Map(),
    rejected: new Map(),
    params: DEFAULT_LINKS,
  };

  it("leaves off-field tracks out of the set", () => {
    const all = proposeMoment(input);
    expect(all.here.map((t) => t.trackId)).toEqual([1, 2, 3]);
    const some = proposeMoment({ ...input, offField: new Set([2]) });
    expect(some.open.map((t) => t.trackId)).toEqual([1, 3, 4]);
    expect(some.here.map((t) => t.trackId)).toEqual([1, 3]);
  });

  it("names the coach's own moment when asked, not the busiest one", () => {
    const mine = proposeMoment({ ...input, atT: 25 });
    expect(mine.at).toBe(25);
    expect(mine.here.map((t) => t.trackId)).toEqual([4]);
    // Nobody unnamed on that frame.
    expect(proposeMoment({ ...input, atT: 15 }).at).toBeNull();
  });

  it("finds nobody when everyone left is off the field", () => {
    expect(proposeMoment({ ...input, offField: new Set([1, 2, 3, 4]) }).at).toBeNull();
  });

  it("proposes at most maxPicks names, the surest first", () => {
    // Ana looks like track 2 and nobody else does (looks as `lookDistance` reads them).
    const looks = new Map([["ana", [0, 0]], ["bo", [10, 10]], ["cy", [-10, 10]]]);
    const looked = tracks.map((t) => ({ ...t, look: t.trackId === 2 ? [0, 0] : t.trackId === 1 ? [10, 10] : [-10, 10] }));
    const players = { ...input, tracks: looked, allTracks: looked, ourPlayers: new Set(["ana", "bo", "cy"]), playerLooks: looks, minLogOdds: -50 };
    const all = proposeMoment({ ...players, maxPicks: null });
    expect(all.picks.length).toBe(3);
    const one = proposeMoment({ ...players, maxPicks: 1 });
    expect(one.picks.length).toBe(1);
    const surest = [...all.picks].sort((a, b) => b.logOdds - a.logOdds)[0]!;
    expect(one.picks[0]!.logOdds).toBe(surest.logOdds);
  });

  it("still proposes a player from their number read alone, at the app's threshold", () => {
    const numbered = tracks.map((t) => (t.trackId === 2 ? { ...t, jersey: { "24": 6 } } : t));
    const set = proposeMoment({
      ...input,
      tracks: numbered,
      allTracks: numbered,
      ourPlayers: new Set(["ana", "bo"]),
      numbers: { byPlayer: new Map([["ana", "24"], ["bo", "7"]]), roster: new Set(["24", "7"]), logOdds: NUMBER_LOG_ODDS },
    });
    expect(set.picks.map((p) => [p.trackId, p.playerId])).toEqual([[2, "ana"]]);
  });
});
