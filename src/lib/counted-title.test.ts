import { describe, expect, it } from "vitest";
import { countedTitle } from "./counted-title";

describe("countedTitle", () => {
  it("puts the count in front, replaces an old one, and drops it at 0", () => {
    expect(countedTitle("Practice - Film Room", 3)).toBe("(3) Practice - Film Room");
    expect(countedTitle("(3) Practice - Film Room", 1)).toBe("(1) Practice - Film Room");
    expect(countedTitle("(1) Practice - Film Room", 0)).toBe("Practice - Film Room");
  });
});
