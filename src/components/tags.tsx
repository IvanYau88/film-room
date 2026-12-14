import { Mic, Play } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { TAG_LABELS, type ClipTag } from "@/lib/types";

export const TAG_STYLES: Record<ClipTag, { text: string; bg: string; bar: string; fill: string }> = {
  positive: { text: "text-positive", bg: "bg-positive-bg", bar: "border-l-positive", fill: "bg-positive" },
  negative: { text: "text-negative", bg: "bg-negative-bg", bar: "border-l-negative", fill: "bg-negative" },
  coaching: { text: "text-coaching", bg: "bg-coaching-bg", bar: "border-l-coaching", fill: "bg-coaching" },
};

export function TagBadge({ tag }: { tag: ClipTag }) {
  return (
    <Badge variant={tag} className="font-semibold">
      <span aria-hidden className={cn("size-1.5 rounded-full", TAG_STYLES[tag].fill)} />
      {TAG_LABELS[tag]}
    </Badge>
  );
}

export function PlayIcon({ className = "size-3.5" }: { className?: string }) {
  return <Play className={className} fill="currentColor" strokeWidth={0} aria-hidden />;
}

export function MicIcon({ className = "size-5" }: { className?: string }) {
  return <Mic className={className} aria-hidden />;
}
