"use client";

import type { Units } from "@/lib/units";
import { storedSetting, useStoredSetting } from "./stored-setting";
import { cn } from "@/lib/utils";
import { segmentGroupClass, segmentItemClass } from "@/components/ui/segmented";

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
      className={segmentItemClass(units === value, "min-h-6 px-2 text-xs font-semibold")}
    >
      {label}
    </button>
  );
  return (
    <div role="group" aria-label="Units" className={cn(segmentGroupClass, "shrink-0")}>
      {option("us", "yd", "US units: yards and mph")}
      {option("metric", "m", "Metric: metres, m/s and km/h")}
    </div>
  );
}
