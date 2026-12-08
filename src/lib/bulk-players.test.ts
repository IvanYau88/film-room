import { describe, expect, it } from "vitest";
import { withPlayer } from "./bulk-players";

describe("withPlayer", () => {
  it("adds or removes a player, and says when nothing changes", () => {
    expect(withPlayer(["a"], "b", true)).toEqual(["a", "b"]);
    expect(withPlayer(["a", "b"], "a", false)).toEqual(["b"]);
    expect(withPlayer(["a"], "a", true)).toBeNull();
    expect(withPlayer([], "a", false)).toBeNull();
  });
});
