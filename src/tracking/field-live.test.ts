import { describe, expect, it } from "vitest";
import { frameIndexAt, linesAt, type LiveMappings } from "./field-live";
import type { Mat3 } from "./field";

/** A WFDF field seen from above, filling the frame. */
const TOP_DOWN: Mat3 = [100, 0, 0, 0, 37, 0, 0, 0, 1];

describe("frameIndexAt", () => {
  const times = [10, 10.1, 10.2, 10.3];
  it("finds the nearest frame", () => {
    expect(frameIndexAt(times, 10.14, 0.1)).toBe(1);
    expect(frameIndexAt(times, 10.16, 0.1)).toBe(2);
    expect(frameIndexAt(times, 9.95, 0.1)).toBe(0);
    expect(frameIndexAt(times, 10.35, 0.1)).toBe(3);
  });
  it("finds nothing too far away or in nothing", () => {
    expect(frameIndexAt(times, 11, 0.1)).toBe(-1);
    expect(frameIndexAt([], 10, 0.1)).toBe(-1);
  });
});

describe("linesAt", () => {
  const m: LiveMappings = {
    t: [1, 1.1, 1.2],
    h: [TOP_DOWN, null, TOP_DOWN],
    a: [0, -1, 0],
    anchors: [{ id: "a", field: "wfdf", size: null }],
    colors: {},
  };
  it("projects the field where the frame is mapped", () => {
    const lines = linesAt(m, 1.01, 0.1)!;
    expect(lines.length).toBeGreaterThan(0);
    for (const [p, q] of lines) for (const v of [...p, ...q]) expect(v).toBeGreaterThanOrEqual(-0.0001);
  });
  it("is null where the frame is not mapped or there is no frame", () => {
    expect(linesAt(m, 1.1, 0.04)).toBeNull();
    expect(linesAt(m, 5, 0.1)).toBeNull();
  });
});
