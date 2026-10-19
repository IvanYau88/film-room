import { TAG_LABELS, type ClipTag } from "@/lib/types";

export const btn =
  "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-line bg-surface px-3.5 text-sm font-medium text-ink transition-colors hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-50";
export const btnPrimary =
  "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-turf px-3.5 text-sm font-semibold text-turf-ink transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50";
export const btnDanger =
  "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-line bg-surface px-3.5 text-sm font-medium text-negative transition-colors hover:bg-negative-bg disabled:cursor-not-allowed disabled:opacity-50";
export const field =
  "min-h-10 w-full rounded-lg border border-line bg-surface px-3 text-base text-ink placeholder:text-soft sm:text-sm";

export const TAG_STYLES: Record<ClipTag, { text: string; bg: string; bar: string; fill: string }> = {
  positive: { text: "text-positive", bg: "bg-positive-bg", bar: "border-l-positive", fill: "bg-positive" },
  negative: { text: "text-negative", bg: "bg-negative-bg", bar: "border-l-negative", fill: "bg-negative" },
  coaching: { text: "text-coaching", bg: "bg-coaching-bg", bar: "border-l-coaching", fill: "bg-coaching" },
};

export function TagBadge({ tag }: { tag: ClipTag }) {
  const s = TAG_STYLES[tag];
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${s.bg} ${s.text}`}>
      <span aria-hidden className={`size-1.5 rounded-full ${s.fill}`} />
      {TAG_LABELS[tag]}
    </span>
  );
}

export function PlayIcon({ className = "size-3.5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" className={className} fill="currentColor" aria-hidden>
      <path d="M4 2.5v11l9-5.5z" />
    </svg>
  );
}

export function MicIcon({ className = "size-5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
      <rect x="9" y="3" width="6" height="12" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </svg>
  );
}
