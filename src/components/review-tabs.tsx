"use client";

export type ReviewTab = "clips" | "name" | "throws" | "stats" | "field" | "practice";

export interface TabInfo {
  key: ReviewTab;
  label: string;
  /** A count or short state shown after the label. */
  badge?: string;
}

/** The row of tabs under the video: only the open tab's panels show, so each is one click away. */
export function ReviewTabs({ tabs, tab, onTab }: { tabs: TabInfo[]; tab: ReviewTab; onTab: (t: ReviewTab) => void }) {
  return (
    <div role="tablist" aria-label="Review panels" className="flex gap-1 overflow-x-auto border-b border-line">
      {tabs.map((t) => (
        <button
          key={t.key}
          type="button"
          role="tab"
          aria-selected={t.key === tab}
          onClick={() => onTab(t.key)}
          className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium ${
            t.key === tab ? "border-accent text-ink" : "border-transparent text-soft hover:text-ink"
          }`}
        >
          {t.label}
          {t.badge && <span className="ml-1.5 font-normal text-soft">{t.badge}</span>}
        </button>
      ))}
    </div>
  );
}
