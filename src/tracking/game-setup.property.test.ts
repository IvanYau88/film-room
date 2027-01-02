import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { markedShirt, MIN_SHIRT_CONFIDENCE, shirtTracks } from "./game-setup";

// Property test for a bug fixed in the game film setup: the rule the fix set.

describe("the shirt marked as the other team", () => {
  const header = fc
    .array(fc.record({ label: fc.constantFrom("A", "B"), confidence: fc.double({ min: 0, max: 1, noNaN: true }), named: fc.boolean() }), { maxLength: 30, size: "max" })
    .map((list) => ({
      header: { tracks: list.map((t, k) => ({ track_id: k + 1, team: { label: t.label, confidence: t.confidence, color_rgb: [10, 20, 30] } })) },
      named: new Set(list.flatMap((t, k) => (t.named ? [k + 1] : []))),
    }));

  // 0ca2fb9: the panel kept the chosen shirt only in memory, so after a reload both shirts offered "Other team"
  // again. The choice is read back from the marks the click saved (named tracks are skipped when marking).
  it("is read back from the marks one click made, and nothing is read from no marks", () => {
    fc.assert(
      fc.property(header, fc.constantFrom("A" as const, "B" as const), ({ header: h, named }, shirt) => {
        expect(markedShirt(h, [])).toBeNull();
        const clicked = shirtTracks(h, shirt, named);
        const all = shirtTracks(h, shirt);
        const other = shirt === "A" ? "B" : "A";
        // The click marks the confident, unnamed tracks of one shirt; it shows as chosen when that is at least half of them.
        expect(markedShirt(h, clicked)).toBe(all.length > 0 && clicked.length >= all.length / 2 ? shirt : null);
        expect(markedShirt(h, clicked)).not.toBe(other);
        for (const id of clicked) {
          const team = h.tracks[id - 1]!.team;
          expect(team.label === shirt && team.confidence >= MIN_SHIRT_CONFIDENCE && !named.has(id)).toBe(true);
        }
      }),
    );
  });
});
