"use client";

import type { ReactNode } from "react";
import { NO_FILTER, type ClipFilter } from "@/lib/clip-filter";
import { CLIP_TAGS, TAG_LABELS, type Clip, type Player } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/input";
import { segmentGroupClass, segmentItemClass } from "@/components/ui/segmented";

/**
 * Narrow the review screen's saved clips to one kind and/or one player in them: the player beside the list's
 * heading (`children`, the list's own menu, after it), the kinds on the line below.
 */
export function SavedClipFilter({
  clips,
  roster,
  value,
  onChange,
  children,
}: {
  clips: readonly Clip[];
  roster: readonly Player[];
  value: ClipFilter;
  onChange: (f: ClipFilter) => void;
  children?: ReactNode;
}) {
  const tags = CLIP_TAGS.filter((t) => clips.some((c) => c.tag === t));
  const inClips = roster.filter((p) => clips.some((c) => c.playerIds.includes(p.id)));
  return (
    <>
      {(value.tag || value.playerId) && (
        <Button variant="ghost" size="sm" type="button" onClick={() => onChange(NO_FILTER)}>
          Clear
        </Button>
      )}
      {inClips.length > 0 && (
        <NativeSelect
          aria-label="Saved clips with player"
          className="min-h-8 w-auto max-w-40 text-[0.8125rem]"
          value={value.playerId ?? ""}
          onChange={(e) => onChange({ ...value, playerId: e.target.value || null })}
        >
          <option value="">Any player</option>
          {inClips.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </NativeSelect>
      )}
      {children}
      {tags.length > 1 && (
        <div className="basis-full">
          <div className={segmentGroupClass} role="group" aria-label="Show saved clips">
            {([null, ...tags] as (Clip["tag"] | null)[]).map((t) => (
              <button
                key={t ?? "all"}
                type="button"
                aria-pressed={value.tag === t}
                onClick={() => onChange({ ...value, tag: t })}
                className={segmentItemClass(value.tag === t, "px-2 text-[0.8125rem]")}
              >
                {t ? TAG_LABELS[t] : "All"} <span className="tnum font-normal text-muted-foreground">{t ? clips.filter((c) => c.tag === t).length : clips.length}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
