import { describe, expect, it } from "vitest";
import { nextRotation, parseViews, rotatePoint, viewSize } from "./map-view";

describe("map view", () => {
  it("turns a field point a quarter at a time, keeping it inside the turned drawing", () => {
    const [L, W] = [100, 37];
    // End A's corner on sideline 1, turned clockwise each time.
    expect(rotatePoint([0, 0], L, W, 0)).toEqual([0, 0]);
    expect(rotatePoint([0, 0], L, W, 90)).toEqual([37, 0]);
    expect(rotatePoint([0, 0], L, W, 180)).toEqual([100, 37]);
    expect(rotatePoint([0, 0], L, W, 270)).toEqual([0, 100]);
    for (const r of [0, 90, 180, 270] as const) {
      const [w, h] = viewSize(L, W, r);
      for (const pt of [[0, 0], [100, 37], [30, 5]] as [number, number][]) {
        const [x, y] = rotatePoint(pt, L, W, r);
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(w);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(h);
      }
    }
    expect(viewSize(L, W, 90)).toEqual([37, 100]);
    expect([0, 90, 180, 270].map((r) => nextRotation(r as 0))).toEqual([90, 180, 270, 0]);
  });

  it("reads back each film's view, dropping what it does not know", () => {
    const views = parseViews(
      JSON.stringify({
        f1: { rotation: 90, colours: { A: "red", disc: "yellow", B: "chartreuse", space: 3 } },
        f2: { rotation: 45 },
        f3: "nonsense",
      }),
    );
    expect(views).toEqual({ f1: { rotation: 90, colours: { A: "red", disc: "yellow" } }, f2: { rotation: 0, colours: {} } });
    expect(parseViews("not json")).toEqual({});
    expect(parseViews(null)).toEqual({});
  });
});
