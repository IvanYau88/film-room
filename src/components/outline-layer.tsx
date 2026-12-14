import { outlineIn, outlinePath } from "@/tracking/outline";
import type { OverlayBox } from "@/tracking/types";

/**
 * The paused overlay's person outlines (`outline.ts`), in the same colours as its boxes: named, a guess
 * (dashed), the person in question, a name on two boxes, opponents faint. Not clickable: the boxes on top
 * stay the click targets. Boxes without an outline (a film tracked before outlines) are left to the box.
 */
export function OutlineLayer({
  boxes,
  names,
  selectedTrack,
  spotlightTrack = null,
  focusTrack = null,
}: {
  boxes: OverlayBox[];
  names: ReadonlyMap<string, string>;
  selectedTrack: number | null;
  spotlightTrack?: number | null;
  focusTrack?: number | null;
}) {
  if (!boxes.some((b) => b.outline)) return null;
  return (
    <svg
      className="pointer-events-none absolute inset-0 size-full overflow-visible"
      viewBox="0 0 1 1"
      preserveAspectRatio="none"
      aria-hidden
      data-outlines
    >
      {boxes.map((b) => {
        if (!b.outline) return null;
        const d = outlinePath(outlineIn(b.box, b.outline));
        if (!d) return null;
        const name = b.playerId ? names.get(b.playerId) : undefined;
        const twice = !!b.playerId && boxes.some((o) => o !== b && o.playerId === b.playerId);
        const guess = !name && (spotlightTrack === b.trackId || (!!b.suggestion && names.has(b.suggestion.playerId)));
        const selected = b.trackId === selectedTrack || spotlightTrack === b.trackId;
        const focused = b.trackId === focusTrack;
        const tone = focused
          ? "stroke-fuchsia-400 fill-fuchsia-400/20"
          : twice
            ? "stroke-negative fill-negative/20"
            : name
              ? "stroke-primary fill-primary/15"
              : guess
                ? "stroke-coaching fill-coaching/10"
                : b.opponent
                  ? "stroke-white/35 fill-white/5"
                  : "stroke-white/85 fill-white/10";
        return (
          <g key={b.trackId} opacity={b.interp ? 0.6 : 1} data-track={b.trackId}>
            {selected && (
              <path
                d={d}
                fill="none"
                className="stroke-white"
                strokeWidth={6}
                strokeOpacity={0.5}
                vectorEffect="non-scaling-stroke"
                strokeLinejoin="round"
              />
            )}
            <path
              d={d}
              className={tone}
              strokeWidth={focused || selected ? 3 : 2}
              strokeDasharray={!name && guess ? "4 3" : undefined}
              vectorEffect="non-scaling-stroke"
              strokeLinejoin="round"
            />
          </g>
        );
      })}
    </svg>
  );
}
