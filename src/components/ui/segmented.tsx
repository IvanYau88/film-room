import { cn } from "@/lib/utils";

/**
 * shadcn's toggle-group / tabs-list look for a row of mutually exclusive choices: a muted track, the chosen item
 * raised onto it. Kept as class helpers so each control keeps its own markup (`role="group"` and `aria-pressed`, or
 * `role="tablist"` and `aria-selected`).
 */
export const segmentGroupClass = "inline-flex w-fit items-center gap-0.5 rounded-lg bg-muted p-[3px] text-muted-foreground";

export function segmentItemClass(on: boolean, className?: string) {
  return cn(
    "inline-flex min-h-7 items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-transparent px-2.5 text-sm font-medium transition-[color,background-color,box-shadow] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50",
    on ? "bg-background text-foreground shadow-sm dark:border-input dark:bg-input/40" : "hover:text-foreground",
    className,
  );
}
