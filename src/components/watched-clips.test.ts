import { describe, expect, it } from "vitest";
import { addWatched, parseWatched } from "./watched-clips";

describe("watched clips", () => {
  it("reads only a list of ids", () => {
    expect(parseWatched(null)).toEqual([]);
    expect(parseWatched("not json")).toEqual([]);
    expect(parseWatched('{"a":1}')).toEqual([]);
    expect(parseWatched('["a", 2, "b"]')).toEqual(["a", "b"]);
  });

  it("adds a clip as the latest, once, and forgets the oldest past the cap", () => {
    expect(addWatched(["a", "b"], "a")).toEqual(["b", "a"]);
    expect(addWatched(["a", "b"], "b")).toEqual(["a", "b"]);
    expect(addWatched(["a", "b", "c"], "d", 3)).toEqual(["b", "c", "d"]);
  });
});
