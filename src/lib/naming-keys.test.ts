import { describe, expect, it } from "vitest";
import { namingAnswer } from "./naming-keys";

const key = (k: string, mods: Partial<{ altKey: boolean; ctrlKey: boolean; metaKey: boolean }> = {}) => ({
  key: k,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  ...mods,
});

describe("namingAnswer", () => {
  it("reads Enter, N and S on the page", () => {
    expect(namingAnswer(key("Enter"), "page")).toBe("yes");
    expect(namingAnswer(key("n"), "page")).toBe("not");
    expect(namingAnswer(key("N"), "page")).toBe("not");
    expect(namingAnswer(key("s"), "page")).toBe("skip");
    expect(namingAnswer(key("x"), "page")).toBeNull();
  });

  it("never fires while typing", () => {
    for (const k of ["Enter", "n", "s"]) expect(namingAnswer(key(k), "typing")).toBeNull();
  });

  it("leaves Enter on a focused button to the button", () => {
    expect(namingAnswer(key("Enter"), "control")).toBeNull();
    expect(namingAnswer(key("s"), "control")).toBe("skip");
  });

  it("leaves shortcuts with a modifier to the browser", () => {
    expect(namingAnswer(key("s", { ctrlKey: true }), "page")).toBeNull();
    expect(namingAnswer(key("n", { metaKey: true }), "page")).toBeNull();
    expect(namingAnswer(key("Enter", { altKey: true }), "page")).toBeNull();
  });
});
