import { Mic, Play } from "lucide-react";
import { cn } from "@/lib/utils";
import { TAG_LABELS, type ClipTag } from "@/lib/types";

export const TAG_STYLES: Record<ClipTag, { text: string; bg: string; bar: string; fill: string }> = {
  positive: { text: "text-positive", bg: "bg-positive-bg", bar: "border-l-positive", fill: "bg-positive" },
  negative: { text: "text-negative", bg: "bg-negative-bg", bar: "border-l-negative", fill: "bg-negative" },
  coaching: { text: "text-coaching", bg: "bg-coaching-bg", bar: "border-l-coaching", fill: "bg-coaching" },
};

/** A clip's kind in its colour, with the word beside the dot: never the colour alone. */
export function TagLabel({ tag }: { tag: ClipTag }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 font-medium whitespace-nowrap", TAG_STYLES[tag].text)}>
      <span aria-hidden className="size-2 rounded-full bg-current" />
      {TAG_LABELS[tag]}
    </span>
  );
}

export function PlayIcon({ className = "size-3.5" }: { className?: string }) {
  return <Play className={className} fill="currentColor" strokeWidth={0} aria-hidden />;
}

export function MicIcon({ className = "size-5" }: { className?: string }) {
  return <Mic className={className} aria-hidden />;
}
