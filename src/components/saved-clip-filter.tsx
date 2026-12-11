"use client";

import { NO_FILTER, type ClipFilter } from "@/lib/clip-filter";
import { CLIP_TAGS, TAG_LABELS, type Clip, type Player } from "@/lib/types";
import { field } from "./ui";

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
        className="flex items-center gap-1 rounded-lg border border-line p-0.5 text-sm"
        role="group"
        aria-label="Show saved clips"
      >
        {([null, ...tags] as (Clip["tag"] | null)[]).map((t) => (
          <button
            key={t ?? "all"}
            type="button"
            aria-pressed={value.tag === t}
            onClick={() => onChange({ ...value, tag: t })}
            className={`rounded-md px-2.5 py-1 font-medium transition-colors ${value.tag === t ? "bg-accent text-accent-ink" : "text-soft hover:text-ink"}`}
          >
            {t ? TAG_LABELS[t] : "All"}
          </button>
        ))}
      </div>
      {inClips.length > 0 && (
        <select
          aria-label="Saved clips with player"
          className={`${field} w-auto text-sm`}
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
        </select>
      )}
      {(value.tag || value.playerId) && (
        <button
          type="button"
          className="text-sm text-soft underline-offset-2 hover:text-ink hover:underline"
          onClick={() => onChange(NO_FILTER)}
        >
          Clear
        </button>
      )}
    </div>
  );
}
