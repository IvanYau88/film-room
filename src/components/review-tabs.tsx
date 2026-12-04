"use client";

export type ReviewTab = "clips" | "name" | "throws" | "map" | "stats" | "field" | "practice";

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
    <div role="tablist" aria-label="Review panels" className={`flex gap-1 overflow-x-auto overflow-y-hidden shadow-[inset_0_-1px_0_var(--color-line)] ${className}`}>
      {tabs.map((t) => (
        <button
          key={t.key}
          type="button"
          role="tab"
          aria-selected={t.key === tab}
          onClick={() => onTab(t.key)}
          className={`whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium ${
            t.key === tab ? "border-accent text-ink" : "border-transparent text-soft hover:text-ink"
          }`}
        >
          {t.label}
          {t.badge && (
            <span className="tnum ml-1.5 font-normal text-soft" title={t.badgeTitle}>
              {t.badge}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}
