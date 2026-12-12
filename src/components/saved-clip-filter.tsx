"use client";

import { NO_FILTER, type ClipFilter } from "@/lib/clip-filter";
import { CLIP_TAGS, TAG_LABELS, type Clip, type Player } from "@/lib/types";
import { NativeSelect } from "@/components/ui/input";
import { segmentGroupClass, segmentItemClass } from "@/components/ui/segmented";

/** Narrow the review screen's saved clips to one kind and/or one player in them. */
export function SavedClipFilter({
  clips,
  roster,
  value,
  onChange,
}: {
  clips: readonly Clip[];
  roster: readonly Player[];
  value: ClipFilter;
  onChange: (f: ClipFilter) => void;
}) {
  const tags = CLIP_TAGS.filter((t) => clips.some((c) => c.tag === t));
  const inClips = roster.filter((p) =>
    clips.some((c) => c.playerIds.includes(p.id)),
  );
  return (
    <div className="mb-2 flex flex-wrap items-center gap-2">
      <div
        className={segmentGroupClass}
        role="group"
        aria-label="Show saved clips"
      >
        {([null, ...tags] as (Clip["tag"] | null)[]).map((t) => (
          <button
            key={t ?? "all"}
            type="button"
            aria-pressed={value.tag === t}
            onClick={() => onChange({ ...value, tag: t })}
            className={segmentItemClass(value.tag === t)}
          >
            {t ? TAG_LABELS[t] : "All"}
          </button>
        ))}
      </div>
      {inClips.length > 0 && (
        <NativeSelect
          aria-label="Saved clips with player"
          className="w-auto text-sm"
          value={value.playerId ?? ""}
          onChange={(e) =>
            onChange({ ...value, playerId: e.target.value || null })
          }
        >
          <option value="">Any player</option>
          {inClips.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </NativeSelect>
      )}
      {(value.tag || value.playerId) && (
        <button
          type="button"
          className="text-sm text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          onClick={() => onChange(NO_FILTER)}
        >
          Clear
        </button>
      )}
    </div>
  );
}
