import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { TrackEnds, TrackLabel } from "./labels";
import { DEFAULT_LINKS } from "./links";
import { MOMENT_MAX_PICKS, MOMENT_MIN_LOG_ODDS, NUMBER_LOG_ODDS, proposeMoment } from "./moment";

// Property test for bugs fixed in "Name everyone here": the rules the fixes set, for any film.

/** How our six players look, and the numbers three of them wear; "x1" plays for the other team. */
const LOOKS: Record<string, number[]> = { p1: [1, 0, 0, 2], p2: [-5, 6, 1, -2], p3: [4, -4, 5, 0], p4: [9, 9, -3, 1], p5: [-8, -7, 2, 6], p6: [0, 12, -9, -5] };
const NUMBERS = new Map([["p1", "24"], ["p2", "4"], ["p3", "7"]]);
const PLAYERS = Object.keys(LOOKS);
const OURS = new Set(Object.keys(LOOKS));

const film = fc
  .array(
    fc.record({
      first: fc.integer({ min: 0, max: 60 }),
      len: fc.integer({ min: 1, max: 40 }),
      who: fc.constantFrom(...PLAYERS),
      off: fc.double({ min: -0.4, max: 0.4, noNaN: true }),
      named: fc.constantFrom(null, null, null, null, "p1", "p2", "p3", "x1"),
      says: fc.constantFrom(null, null, "24", "4", "7"),
      mark: fc.constantFrom("none", "none", "none", "opponent", "offField", "skip"),
    }),
    { minLength: 1, maxLength: 12, size: "max" },
  )
  .map((list) => {
    const tracks = list.map((t, k): TrackEnds => ({
      trackId: k + 1,
      firstT: t.first,
      lastT: t.first + t.len,
      firstBox: [0.4, 0.4, 0.02, 0.1],
      lastBox: [0.4, 0.4, 0.02, 0.1],
      team: null,
      look: LOOKS[t.who]!.map((x, i) => x + (i % 2 ? t.off : -t.off)),
      ...(t.says ? { jersey: { [t.says]: 5 } } : {}),
    }));
    const named = list.flatMap((t, k): TrackLabel[] => (t.named ? [{ id: `l${k}`, trackId: k + 1, playerId: t.named, startT: t.first, endT: t.first + t.len }] : []));
    const marked = (mark: string) => list.flatMap((t, k) => (t.mark === mark ? [k + 1] : []));
    return { tracks, named, opponents: marked("opponent"), offField: new Set(marked("offField")), skip: new Set(marked("skip")) };
  });

describe("Name everyone here", () => {
  // Fixes to the set: the sideline crowd was offered names (9e95e00), a lone digit that is half of a teammate's
  // number named the wrong player (fc9d196), and unsure names were offered (afaf76c: only sure ones, at most
  // four). With the set's own rules (562e89d, 469e0e5): each person a different one of our players, never the
  // other team, a named or passed-over track, or a player busy elsewhere or turned down.
  it("offers only sure, different names of our players, to people it may name", () => {
    const turnedDown = fc.array(fc.tuple(fc.constantFrom(...PLAYERS), fc.integer({ min: 1, max: 12 })), { maxLength: 4 });
    fc.assert(
      fc.property(film, turnedDown, fc.boolean(), ({ tracks, named, opponents, offField, skip }, no, withNumbers) => {
        const rejected = new Map<string, Set<number>>();
        for (const [playerId, trackId] of no) rejected.set(playerId, (rejected.get(playerId) ?? new Set()).add(trackId));
        const { at, here, picks } = proposeMoment({
          tracks,
          allTracks: tracks,
          named,
          ourPlayers: OURS,
          opponentTracks: opponents,
          playerLooks: new Map(Object.entries(LOOKS)),
          playerTeams: new Map(),
          rejected,
          params: DEFAULT_LINKS,
          skip,
          offField,
          numbers: withNumbers ? { byPlayer: NUMBERS, roster: new Set(NUMBERS.values()), logOdds: NUMBER_LOG_ODDS } : null,
        });
        if (at === null) {
          expect(picks).toEqual([]);
          return;
        }
        const labelled = new Set(named.map((l) => l.trackId));
        for (const t of here) {
          expect(t.firstT <= at && at <= t.lastT).toBe(true);
          expect(labelled.has(t.trackId) || opponents.includes(t.trackId) || offField.has(t.trackId) || skip.has(t.trackId)).toBe(false);
        }
        expect(picks.length).toBeLessThanOrEqual(MOMENT_MAX_PICKS);
        expect(new Set(picks.map((p) => p.playerId)).size).toBe(picks.length);
        expect(new Set(picks.map((p) => p.trackId)).size).toBe(picks.length);
        for (const p of picks) {
          const t = here.find((h) => h.trackId === p.trackId);
          expect(t).toBeDefined();
          expect(OURS.has(p.playerId)).toBe(true);
          expect(p.logOdds).toBeGreaterThan(MOMENT_MIN_LOG_ODDS);
          expect(rejected.get(p.playerId)?.has(p.trackId) ?? false).toBe(false);
          const slack = DEFAULT_LINKS.busySlackSec;
          expect(named.some((l) => l.playerId === p.playerId && l.startT < t!.lastT - slack && t!.firstT + slack < l.endT)).toBe(false);
          // "4" is half of "24", so it is not a read; "24" and "7" say who the track is.
          const says = Object.keys(t!.jersey ?? {})[0];
          if (withNumbers && (says === "24" || says === "7")) expect(NUMBERS.get(p.playerId)).toBe(says);
        }
      }),
    );
  });
});
