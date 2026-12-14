"use client";

import { segmentGroupClass, segmentItemClass } from "@/components/ui/segmented";
import { cn } from "@/lib/utils";

export type ReviewTab = "clips" | "name" | "throws" | "analytics" | "map" | "stats" | "field" | "practice";

export interface TabInfo {
  key: ReviewTab;
  label: string;
  /** A count or short state shown after the label. */
  badge?: string;
  /** Says what the badge counts, on hover. */
  badgeTitle?: string;
}

/** The row of tabs under the video: only the open tab's panels show, so each is one click away. */
export function ReviewTabs({ tabs, tab, onTab, className = "" }: { tabs: TabInfo[]; tab: ReviewTab; onTab: (t: ReviewTab) => void; className?: string }) {
  return (
    <div role="tablist" aria-label="Review panels" className={cn(segmentGroupClass, "w-full flex-wrap justify-start", className)}>
      {tabs.map((t) => (
        <button
          key={t.key}
          type="button"
          role="tab"
          aria-selected={t.key === tab}
          onClick={() => onTab(t.key)}
          className={segmentItemClass(t.key === tab, "min-h-8 px-3")}
        >
          {t.label}
          {t.badge && (
            <span className="tnum font-normal text-muted-foreground" title={t.badgeTitle}>
              {t.badge}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}
