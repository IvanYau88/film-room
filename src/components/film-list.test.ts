import { describe, expect, it } from "vitest";
import { filmMatches, unreviewedFirst } from "./film-list";

const film = (title: string, playedOn: string) => ({ title, name: { playedOn } });

describe("filmMatches", () => {
  const f = film("Regionals vs Chicago", "2026-11-09");

  it("matches every word, in the title or the date, any case", () => {
    expect(filmMatches(f, "")).toBe(true);
    expect(filmMatches(f, "chicago")).toBe(true);
    expect(filmMatches(f, "Regionals chicago")).toBe(true);
    expect(filmMatches(f, "nov 9")).toBe(true);
    expect(filmMatches(f, "November")).toBe(true);
    expect(filmMatches(f, "monday")).toBe(true);
    expect(filmMatches(f, "2026-11")).toBe(true);
  });

  it("leaves out a film missing any word", () => {
    expect(filmMatches(f, "chicago boston")).toBe(false);
    expect(filmMatches(f, "tuesday")).toBe(false);
  });
});

describe("unreviewedFirst", () => {
  it("moves films with no clips or drafts to the front, keeping the rest in order", () => {
    const f = (id: string, clipCount: number, pendingCount: number) => ({ id, clipCount, pendingCount });
    const order = unreviewedFirst([f("a", 2, 0), f("b", 0, 0), f("c", 0, 1), f("d", 0, 0)]).map((x) => x.id);
    expect(order).toEqual(["b", "d", "a", "c"]);
  });
});
