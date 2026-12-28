"use client";

import { cn } from "@/lib/utils";

export type ReviewTab = "clips" | "name" | "throws" | "map" | "stats" | "field" | "practice";

export interface TabInfo {
  key: ReviewTab;
  label: string;
  /** A count or short state shown after the label. */
  badge?: string;
  /** Says what the badge counts, on hover. */
  badgeTitle?: string;
  /** The badge counts work waiting for the coach. */
  due?: boolean;
}

/** The row of tabs beside the film: only the open tab's panels show, so each is one click away. */
export function ReviewTabs({ tabs, tab, onTab, className = "" }: { tabs: TabInfo[]; tab: ReviewTab; onTab: (t: ReviewTab) => void; className?: string }) {
  return (
    <div role="tablist" aria-label="Review panels" className={cn("flex overflow-x-auto border-b border-border px-2.5 [scrollbar-width:none]", className)}>
      {tabs.map((t) => (
        <button
          key={t.key}
          type="button"
          role="tab"
          aria-selected={t.key === tab}
          onClick={() => onTab(t.key)}
          className="inline-flex min-h-11 shrink-0 items-center gap-1.5 border-b-2 border-transparent px-1.5 pt-0.5 text-[0.8125rem] font-medium whitespace-nowrap text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset aria-selected:border-foreground aria-selected:text-foreground"
        >
          {t.label}
          {t.badge && (
            <span className={cn("tnum", t.due ? "min-w-[1.125rem] rounded-full bg-coaching px-1.5 text-center text-xs leading-[1.125rem] font-semibold text-background" : "font-normal")} title={t.badgeTitle}>
              {t.badge}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}
