import { Mic, Play } from "lucide-react";
import { cn } from "@/lib/utils";
import { TAG_LABELS, type ClipTag } from "@/lib/types";

export const TAG_STYLES: Record<ClipTag, { text: string; bg: string; fill: string }> = {
  positive: { text: "text-positive", bg: "bg-positive-bg", fill: "bg-positive" },
  negative: { text: "text-negative", bg: "bg-negative-bg", fill: "bg-negative" },
  coaching: { text: "text-coaching", bg: "bg-coaching-bg", fill: "bg-coaching" },
};

/** The clip's kind: its name in the text colour beside a dot in the kind's own, so the notes stay the loudest thing. */
export function TagLabel({ tag }: { tag: ClipTag }) {
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap">
      <span aria-hidden className={cn("size-2 rounded-full", TAG_STYLES[tag].fill)} />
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
