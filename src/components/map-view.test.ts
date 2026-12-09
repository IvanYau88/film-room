import { describe, expect, it } from "vitest";
import { DEFAULT_LAYERS, dotOpacity, FADED_OPACITY, nextRotation, parseLayers, parseViews, rotatePoint, serializeLayers, viewSize } from "./map-view";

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

describe("map layers", () => {
  it("reads stored layers, keeping defaults for anything missing or wrong", () => {
    expect(parseLayers(null)).toEqual(DEFAULT_LAYERS);
    expect(parseLayers("not json")).toEqual(DEFAULT_LAYERS);
    const got = parseLayers(JSON.stringify({ show: { names: false, disc: "no", bogus: false }, others: "hide", dotSize: "huge" }));
    expect(got.show.names).toBe(false);
    expect(got.show.disc).toBe(true);
    expect(got.others).toBe("hide");
    expect(got.dotSize).toBe("medium");
  });

  it("stores nothing when every layer is the default, and round-trips a change", () => {
    expect(serializeLayers(DEFAULT_LAYERS)).toBeNull();
    const changed = { ...DEFAULT_LAYERS, show: { ...DEFAULT_LAYERS.show, marking: false }, dotSize: "large" as const };
    expect(parseLayers(serializeLayers(changed))).toEqual(changed);
  });

  it("fades or hides everyone else only while the followed player is on the map", () => {
    const fade = DEFAULT_LAYERS;
    expect(dotOpacity("A", true, true, fade)).toBe(1);
    expect(dotOpacity("B", false, true, fade)).toBe(FADED_OPACITY);
    expect(dotOpacity("B", false, false, fade)).toBe(1);
    expect(dotOpacity("A", false, true, { ...fade, others: "hide" })).toBeNull();
    expect(dotOpacity("A", false, true, { ...fade, others: "show" })).toBe(1);
  });

  it("leaves out a team that is switched off, but never the followed player", () => {
    const noB = { ...DEFAULT_LAYERS, show: { ...DEFAULT_LAYERS.show, teamB: false, unknown: false } };
    expect(dotOpacity("B", false, false, noB)).toBeNull();
    expect(dotOpacity(null, false, false, noB)).toBeNull();
    expect(dotOpacity("B", true, true, noB)).toBe(1);
    expect(dotOpacity("A", false, false, noB)).toBe(1);
  });
});
