import { describe, expect, it } from "vitest";
import { filmName, longDay, shortDay } from "./film-title";

describe("filmName", () => {
  it("reads the played date and kind from a dated title", () => {
    expect(filmName("11 9 practice", "2026-11-28")).toEqual({
      playedOn: "2026-11-09",
      kind: "Practice",
      display: "Practice, Mon Nov 9",
      fromTitle: true,
    });
    expect(filmName("11 14 scrim", "2026-11-14").display).toBe("Scrim, Sat Nov 14");
    expect(filmName("10/26 practice", "2026-11-10").playedOn).toBe("2026-10-26");
    expect(filmName("UTD Ultimate - 11 9 practice", "2026-11-28").playedOn).toBe("2026-11-09");
  });

  it("puts a title date with no year on or before the day it was added", () => {
    expect(filmName("12 30 practice", "2027-01-04").playedOn).toBe("2026-12-30");
    expect(filmName("1 3 practice", "2027-01-04").playedOn).toBe("2027-01-03");
  });

  it("takes a year from the title", () => {
    expect(filmName("11.9.25 practice", "2026-11-28").playedOn).toBe("2025-11-09");
    expect(filmName("11-9-2025 scrim", "2026-11-28").playedOn).toBe("2025-11-09");
  });

  it("keeps a title with no date, or an impossible one, as typed", () => {
    expect(filmName("Regionals final vs Texas", "2026-05-02")).toEqual({
      playedOn: "2026-05-02",
      kind: "Regionals final vs Texas",
      display: "Regionals final vs Texas",
      fromTitle: false,
    });
    expect(filmName("13 40 practice", "2026-11-28").fromTitle).toBe(false);
    expect(filmName("2 30 practice", "2026-11-28").fromTitle).toBe(false);
  });

  it("calls a bare date a film", () => {
    expect(filmName("11 9", "2026-11-28").display).toBe("Film, Mon Nov 9");
  });
});

describe("day formats", () => {
  it("formats a day the same in every time zone", () => {
    expect(shortDay("2026-11-09")).toBe("Mon Nov 9");
    expect(longDay("2026-11-09")).toBe("November 9, 2026");
  });
});
