"use client";

import type { Units } from "@/lib/units";
import { storedSetting, useStoredSetting } from "./stored-setting";

/** US units (yards, mph) or metric, per browser; US unless the coach switches (`src/lib/units.ts`). */
const unitsSetting = storedSetting<Units>("film-room:units", (raw) => (raw === "metric" ? "metric" : "us"), (u) => u);

export function useUnits(): [Units, (units: Units) => void] {
  return useStoredSetting(unitsSetting, "us");
}

/** The yards / metres switch in the top bar. */
export function UnitsToggle() {
  const [units, setUnits] = useUnits();
  const option = (value: Units, label: string, title: string) => (
    <button
      type="button"
      aria-pressed={units === value}
      title={title}
      onClick={() => setUnits(value)}
      className={`rounded-md px-2 py-1 text-xs font-semibold transition-colors ${
        units === value ? "bg-surface-2 text-ink" : "text-soft hover:text-ink"
      }`}
    >
      {label}
    </button>
  );
  return (
    <div role="group" aria-label="Units" className="flex shrink-0 items-center rounded-lg border border-line p-0.5">
      {option("us", "yd", "US units: yards and mph")}
      {option("metric", "m", "Metric: metres, m/s and km/h")}
    </div>
  );
}
