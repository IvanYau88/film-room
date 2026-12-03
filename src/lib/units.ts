/**
 * Distances, speeds and areas for display, in US units (yards, mph) or metric (metres, m/s, km/h).
 * Everything is measured and stored in metres; only what the coach reads changes. The choice is per browser
 * (`src/components/units.ts`, the toggle in the top bar), US by default.
 */
export type Units = "us" | "metric";

const M_PER_YD = 0.9144;
const MPH_PER_MS = 3600 / 1609.344;

/** A distance in metres, in the chosen units, as a number. */
export function fromMetres(m: number, units: Units): number {
  return units === "us" ? m / M_PER_YD : m;
}

/** A distance typed in the chosen units, in metres. */
export function toMetres(v: number, units: Units): number {
  return units === "us" ? v * M_PER_YD : v;
}

export const distanceUnit = (units: Units): string => (units === "us" ? "yd" : "m");

/** "34 yd" or "31 m". */
export function formatDistance(m: number, units: Units, digits = 0): string {
  return `${fromMetres(m, units).toFixed(digits)} ${distanceUnit(units)}`;
}

/** "12 yd²" or "10 m²". */
export function formatArea(m2: number, units: Units, digits = 0): string {
  const v = units === "us" ? m2 / (M_PER_YD * M_PER_YD) : m2;
  return `${v.toFixed(digits)} ${distanceUnit(units)}²`;
}

/**
 * A speed in metres a second: mph in US units; metric in m/s, or km/h where a rounded figure reads better
 * (a cut's peak, the fast-run threshold).
 */
export function formatSpeed(ms: number, units: Units, digits = 1, metric: "m/s" | "km/h" = "m/s"): string {
  if (units === "us") return `${(ms * MPH_PER_MS).toFixed(digits)} mph`;
  return metric === "km/h" ? `${(ms * 3.6).toFixed(digits)} km/h` : `${ms.toFixed(digits)} m/s`;
}
