import { describe, expect, it } from "vitest";
import { slugify, uniqueSlug } from "./slug";

describe("slugify", () => {
  it("makes url-safe slugs", () => {
    expect(slugify("Josh")).toBe("josh");
    expect(slugify("  Zoë O'Brien ")).toBe("zoe-o-brien");
    expect(slugify("!!!")).toBe("player");
  });
});

describe("uniqueSlug", () => {
  it("avoids taken slugs", () => {
    expect(uniqueSlug("Josh", new Set())).toBe("josh");
    expect(uniqueSlug("Josh", new Set(["josh"]))).toBe("josh-2");
    expect(uniqueSlug("Josh", new Set(["josh", "josh-2"]))).toBe("josh-3");
  });
});
