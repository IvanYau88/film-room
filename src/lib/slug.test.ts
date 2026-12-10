import { describe, expect, it } from "vitest";
import { slugify, uniqueSlug } from "./slug";

describe("slugify", () => {
  it("makes url-safe slugs", () => {
    expect(slugify("Joel")).toBe("joel");
    expect(slugify("  Zoë O'Brien ")).toBe("zoe-o-brien");
    expect(slugify("!!!")).toBe("player");
  });
});

describe("uniqueSlug", () => {
  it("avoids taken slugs", () => {
    expect(uniqueSlug("Joel", new Set())).toBe("joel");
    expect(uniqueSlug("Joel", new Set(["joel"]))).toBe("joel-2");
    expect(uniqueSlug("Joel", new Set(["joel", "joel-2"]))).toBe("joel-3");
  });
});
