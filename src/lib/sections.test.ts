import { describe, expect, it } from "vitest";
import { placeSection, sectionOver, type Section } from "./sections";

describe("sections", () => {
  const zone: Section = { startSec: 0, endSec: 690, kind: "zone" };

  it("places sections in order, trimming and splitting what they overlap", () => {
    let list = placeSection([], zone);
    list = placeSection(list, { startSec: 690, endSec: 1030, kind: "endzone" });
    list = placeSection(list, { startSec: 300, endSec: 360, kind: "break" });
    expect(list.map((s) => [s.kind, s.startSec, s.endSec])).toEqual([
      ["zone", 0, 300],
      ["break", 300, 360],
      ["zone", 360, 690],
      ["endzone", 690, 1030],
    ]);
    // Covering a section whole replaces it; a sliver under a second is dropped.
    list = placeSection(list, { startSec: 299.5, endSec: 690, kind: "scrim" });
    expect(list.map((s) => s.kind)).toEqual(["zone", "scrim", "endzone"]);
  });

  it("finds the section covering most of a shot", () => {
    const list = [zone, { startSec: 690, endSec: 1030, kind: "endzone" as const }];
    expect(sectionOver(list, 680, 760)?.kind).toBe("endzone");
    expect(sectionOver(list, 2000, 2100)).toBeUndefined();
  });
});
