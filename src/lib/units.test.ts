import { describe, expect, it } from "vitest";
import { formatArea, formatDistance, formatSpeed, fromMetres, toMetres } from "./units";

describe("units", () => {
  it("shows distances in yards or metres", () => {
    expect(formatDistance(100, "us")).toBe("109 yd");
    expect(formatDistance(100, "metric")).toBe("100 m");
    expect(formatDistance(5.3, "us", 1)).toBe("5.8 yd");
  });

  it("shows areas in square yards or square metres", () => {
    expect(formatArea(100, "us")).toBe("120 yd²");
    expect(formatArea(100, "metric")).toBe("100 m²");
  });

  it("shows speeds in mph, or m/s and km/h in metric", () => {
    expect(formatSpeed(7, "us")).toBe("15.7 mph");
    expect(formatSpeed(7, "metric")).toBe("7.0 m/s");
    expect(formatSpeed(7, "metric", 0, "km/h")).toBe("25 km/h");
  });

  it("turns a typed size back into metres", () => {
    expect(toMetres(110, "us")).toBeCloseTo(100.584);
    expect(toMetres(100, "metric")).toBe(100);
    expect(fromMetres(toMetres(40, "us"), "us")).toBeCloseTo(40);
  });
});
