import { describe, expect, it } from "vitest";
import { sheetGroups } from "./print-sheet";
import type { ClipWithFilm } from "./types";

const clip = (id: string, tag: ClipWithFilm["tag"], filmedOn: string, startSec: number): ClipWithFilm =>
  ({
    id,
    tag,
    startSec,
    endSec: startSec + 5,
    note: `note ${id}`,
    coachNote: "secret",
    playerIds: [],
    film: { id: filmedOn, title: "Practice", filmedOn, youtubeId: "x" },
  }) as unknown as ClipWithFilm;

describe("sheetGroups", () => {
  it("groups by kind, newest film first, and leaves coach notes out", () => {
    const g = sheetGroups([clip("a", "coaching", "2026-11-01", 50), clip("b", "positive", "2026-11-01", 10), clip("c", "coaching", "2026-12-01", 5), clip("d", "coaching", "2026-11-01", 20)]);
    expect(g.map((x) => x.tag)).toEqual(["positive", "coaching"]);
    expect(g[1]!.clips.map((c) => c.id)).toEqual(["c", "d", "a"]);
    expect(JSON.stringify(g)).not.toContain("secret");
  });
});
