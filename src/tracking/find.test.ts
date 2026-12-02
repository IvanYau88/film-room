import { describe, expect, it } from "vitest";
import { findPlayer } from "./find";
import type { Box, TrackEnds, TrackLabel } from "./labels";

const ASPECT = 16 / 9;
const box = (cx: number, cy: number, h = 0.1): Box => [cx - h / 3 / ASPECT, cy - h / 2, h / 3 / ASPECT, h];
const track = (trackId: number, firstT: number, lastT: number, cx: number, look: number[] | null): TrackEnds => ({
  trackId,
  firstT,
  lastT,
  firstBox: box(cx, 0.5),
  lastBox: box(cx, 0.5),
  lastVel: null,
  team: null,
  look,
});
const label = (t: TrackEnds, playerId: string): TrackLabel => ({
  id: `l${t.trackId}`,
  trackId: t.trackId,
  playerId,
  startT: t.firstT,
  endT: t.lastT,
});

const JOSH = [1, 0, 0, 2];
const RYAN = [-5, 6, 1, -2];
const like = (look: number[], by: number) => look.map((x, i) => x + (i % 2 ? by : -by));

describe("findPlayer", () => {
  // Josh and Ryan named in the first shot; later shots have tracks that look like one or the other.
  const josh = track(1, 0, 20, 0.3, JOSH);
  const ryan = track(2, 0, 20, 0.6, RYAN);
  const later = [
    track(10, 100, 130, 0.4, like(JOSH, 0.2)),
    track(11, 100, 130, 0.7, like(RYAN, 0.2)),
    track(12, 200, 260, 0.5, like(JOSH, 1)),
    track(13, 300, 310, 0.2, [9, -9, 9, -9]),
  ];
  const tracks = [josh, ryan, ...later];
  const labels = [label(josh, "josh"), label(ryan, "ryan")];
  const find = (extra: TrackLabel[] = [], rejected = new Map<string, Set<number>>()) =>
    findPlayer("josh", tracks, [...labels, ...extra], [50, 150, 250], ASPECT, rejected);

  it("leaves out a track that runs into another of the player's names, even late in the track", () => {
    // Josh is named on a track from 120 s; track 10 (100 to 130 s) could only be him for its first 20 s.
    const joshLater = track(20, 120, 140, 0.9, JOSH);
    const { candidates } = findPlayer("josh", [...tracks, joshLater], [...labels, label(joshLater, "josh")], [50, 150, 250], ASPECT);
    expect(candidates.map((c) => c.trackId)).not.toContain(10);
  });

  it("lists the tracks across the film that look like the player, most likely first", () => {
    const { candidates, noLook } = find();
    expect(noLook).toBe(false);
    expect(candidates.map((c) => c.trackId)).toEqual([10, 12]);
    expect(candidates[0]!.score).toBeGreaterThan(candidates[1]!.score);
    expect(candidates.every((c) => c.via === "looks" && c.conflictsWith === null)).toBe(true);
  });

  it("leaves out named tracks and the ones the coach rejected", () => {
    expect(find([label(later[0]!, "josh")]).candidates.map((c) => c.trackId)).toEqual([12]);
    expect(find([], new Map([["josh", new Set([10])]])).candidates.map((c) => c.trackId)).toEqual([12]);
  });

  it("marks a lookalike on screen at the same time as a likelier one, which cannot also be the player", () => {
    const twin = track(14, 105, 125, 0.8, like(JOSH, 0.5));
    const { candidates } = findPlayer("josh", [...tracks, twin], labels, [50, 150, 250], ASPECT);
    const row = candidates.find((c) => c.trackId === 14);
    expect(row?.conflictsWith).toBe(10);
  });

  it("finds the track right after a named one by motion when the run has no looks", () => {
    const plain = (t: TrackEnds) => ({ ...t, look: null });
    const next = plain(track(20, 21, 40, 0.31, null));
    const { candidates, noLook } = findPlayer("josh", [plain(josh), plain(ryan), next, ...later.map(plain)], labels, [], ASPECT);
    expect(noLook).toBe(true);
    expect(candidates).toEqual([expect.objectContaining({ trackId: 20, via: "continues" })]);
  });

  describe("with jersey numbers", () => {
    const numbers = { own: "31", roster: new Set(["31", "34"]) };
    const read = (t: TrackEnds, jersey: Record<string, number>): TrackEnds => ({ ...t, jersey });
    const findWith = (all: TrackEnds[], rejected = new Map<string, Set<number>>()) =>
      findPlayer("josh", all, labels, [50, 150, 250], ASPECT, rejected, undefined, undefined, numbers);

    it("lists a track showing the player's number as likely, whatever it looks like", () => {
      const odd = later.map((t) => (t.trackId === 13 ? read(t, { "31": 5, "34": 1 }) : t));
      const { candidates } = findWith([josh, ryan, ...odd]);
      expect(candidates.find((c) => c.trackId === 13)).toMatchObject({
        via: "number",
        likely: true,
        score: 0.97,
        number: { read: "31", votes: 5, margin: 4 },
      });
      expect(candidates.map((c) => c.trackId).sort()).toEqual([10, 12, 13]);
    });

    it("leaves out a lookalike wearing a teammate's number", () => {
      const ryans = later.map((t) => (t.trackId === 10 ? read(t, { "34": 4 }) : t));
      expect(findWith([josh, ryan, ...ryans]).candidates.map((c) => c.trackId)).toEqual([12]);
    });

    it("only offers, not trusts, two tracks showing the number at the same time", () => {
      const both = [josh, ryan, read(later[0]!, { "31": 3 }), read(later[1]!, { "31": 3 }), later[2]!];
      const rows = findWith(both).candidates.filter((c) => c.via === "number");
      expect(rows.map((c) => c.trackId).sort()).toEqual([10, 11]);
      // Track 10 also looks like him, so it stays likely on its look; track 11 looks like Ryan.
      expect(rows.find((c) => c.trackId === 11)!.likely).toBe(false);
    });

    it("skips a number track the coach said is not him", () => {
      const odd = [josh, ryan, read(later[3]!, { "31": 5 })];
      expect(findWith(odd, new Map([["josh", new Set([13])]])).candidates.map((c) => c.trackId)).not.toContain(13);
    });
  });
});
