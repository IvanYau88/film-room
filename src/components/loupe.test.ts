import { describe, expect, it } from "vitest";
import { loupeCrop } from "./loupe";

describe("loupeCrop", () => {
  it("centres a patch a few box heights tall on the person", () => {
    const c = loupeCrop([0.5, 0.4, 0.02, 0.06]);
    expect(c.size).toBeCloseTo(0.156);
    expect(c.x + c.size / 2).toBeCloseTo(0.51);
    expect(c.y + c.size / 2).toBeCloseTo(0.43);
  });

  it("keeps the patch inside the frame and within its size limits", () => {
    expect(loupeCrop([0, 0, 0.005, 0.01])).toEqual({ x: 0, y: 0, size: 0.05 });
    const edge = loupeCrop([0.97, 0.9, 0.03, 0.1]);
    expect(edge.x + edge.size).toBeLessThanOrEqual(1);
    expect(edge.y + edge.size).toBeLessThanOrEqual(1);
    expect(loupeCrop([0.2, 0.1, 0.3, 0.8]).size).toBe(0.5);
  });
});
