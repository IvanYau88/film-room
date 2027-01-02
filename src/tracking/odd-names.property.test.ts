import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { TrackEnds, TrackLabel } from "./labels";
import { oddNames, MAX_LISTED, MIN_RATIO } from "./odd-names";

// Property test for a bug fixed in Check names: the rule the fix set, for any film and any answers.

describe("Check names", () => {
  /** How four players look; each named track looks like its player, or now and then like someone else. */
  const LOOKS = [
    [1, 0, 0, 2],
    [-5, 6, 1, -2],
    [4, -4, 5, 0],
    [9, 9, -3, 1],
  ];
  const film = fc
    .array(
      fc.record({ player: fc.integer({ min: 0, max: 3 }), looksLike: fc.option(fc.integer({ min: 0, max: 3 }), { freq: 4 }), off: fc.double({ min: -0.5, max: 0.5, noNaN: true }), hidden: fc.constantFrom(false, false, false, true) }),
      { minLength: 8, maxLength: 30, size: "max" },
    )
    .map((list) => ({
      tracks: list.map((t, k): TrackEnds => ({
        trackId: k + 1,
        firstT: k * 10,
        lastT: k * 10 + 8,
        firstBox: [0.4, 0.4, 0.02, 0.1],
        lastBox: [0.4, 0.4, 0.02, 0.1],
        team: null,
        look: LOOKS[t.looksLike ?? t.player]!.map((x, i) => x + (i % 2 ? t.off : -t.off)),
      })),
      labels: list.map((t, k): TrackLabel => ({ id: `l${k}`, trackId: k + 1, playerId: `p${t.player}`, startT: k * 10, endT: k * 10 + 8 })),
      hidden: new Set(list.flatMap((t, k) => (t.hidden ? [k + 1] : []))),
    }));

  // c719703: answers were not remembered, so a film the coach had checked listed the same names again. Every
  // answer takes its name off the list for good, and a checked film checks to zero.
  it("never lists a name the coach already answered, a hidden track, or a name that looks like its own player", () => {
    fc.assert(
      fc.property(film, ({ tracks, labels, hidden }) => {
        const answered: { trackId: number; playerId: string }[] = [];
        for (let round = 0; round <= labels.length; round++) {
          const listed = oddNames(tracks, labels, hidden, answered);
          expect(listed.length).toBeLessThanOrEqual(MAX_LISTED);
          for (const [k, o] of listed.entries()) {
            expect(hidden.has(o.trackId)).toBe(false);
            expect(answered.some((a) => a.trackId === o.trackId && a.playerId === o.playerId)).toBe(false);
            expect(o.ratio).toBeGreaterThanOrEqual(MIN_RATIO - 0.005);
            expect(o.likePlayerId).not.toBe(o.playerId);
            if (k > 0) expect(o.ratio).toBeLessThanOrEqual(listed[k - 1]!.ratio);
          }
          if (listed.length === 0) return;
          // The coach answers every row: "Looks right".
          answered.push(...listed.map((o) => ({ trackId: o.trackId, playerId: o.playerId })));
        }
        expect(oddNames(tracks, labels, hidden, answered)).toEqual([]);
      }),
    );
  });
});
