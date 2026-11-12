"use client";

import { useState } from "react";
import { formatTime } from "@/lib/clip-range";
import type { Clip, Player } from "@/lib/types";
import type { SuggestionOption } from "@/tracking/labels";
import type { OverlayBox } from "@/tracking/types";
import { btn, btnDanger, btnPrimary } from "./ui";

export type LabelScope = "track" | "from";

interface Props {
  box: OverlayBox;
  atSec: number;
  roster: Player[];
  /** The clip being reviewed at this moment, if any: the named player can be added to it too. */
  clip: Clip | null;
  busy: boolean;
  onAssign: (playerId: string | null, scope: LabelScope, addToClip: boolean) => void;
  /** "Find all of <name>" for the player this track is named as. */
  onFindAll: (playerId: string) => void;
  /** "Not a player": hide the whole track. */
  onHide: () => void;
  onCancel: () => void;
}

/** "Who is this?": name a tracked box from the roster. */
export function TrackIdentify({ box, atSec, roster, clip, busy, onAssign, onFindAll, onHide, onCancel }: Props) {
  const [scope, setScope] = useState<LabelScope>("track");
  const [addToClip, setAddToClip] = useState(true);
  const names = new Map(roster.map((p) => [p.id, p.name]));
  const current = box.playerId ? names.get(box.playerId) : undefined;
  // A sure suggestion is one button; an unsure one offers its two players, side by side.
  const options = [box.suggestion, box.suggestion?.alternative]
    .filter((o): o is SuggestionOption => Boolean(o) && names.has(o!.playerId))
    .map((o) => ({ ...o, name: names.get(o.playerId)! }));
  const assign = (id: string | null) => onAssign(id, scope, Boolean(clip) && addToClip && id !== null);

  return (
    <section aria-label="Who is this?" className="glass glass-accent rounded-xl p-3">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold">
          {current ? `Track ${box.trackId}: ${current}` : "Who is this?"}{" "}
          <span className="font-normal text-soft">
            {current ? "" : `Track ${box.trackId}, `}at {formatTime(atSec)}
          </span>
        </h2>
        <button type="button" className="text-sm font-medium text-soft hover:text-ink" onClick={onCancel}>
          Close
        </button>
      </div>

      {options.length > 0 && !current && (
        <div className="mb-3 flex flex-wrap items-center gap-2" role="group" aria-label="Suggested names">
          {options.length > 1 && <span className="text-sm font-medium text-soft">Name?</span>}
          {options.map((o, i) => (
            <button
              key={o.playerId}
              type="button"
              className={`${i === 0 ? btnPrimary : btn} w-full sm:w-auto`}
              disabled={busy}
              onClick={() => assign(o.playerId)}
            >
              {options.length > 1 ? o.name : `Yes, it's ${o.name}`}
              <span className="font-normal opacity-80">(continues track {o.fromTrackId})</span>
            </button>
          ))}
        </div>
      )}

      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Roster">
        {roster.map((p) => (
          <button
            key={p.id}
            type="button"
            disabled={busy}
            aria-pressed={p.id === box.playerId}
            onClick={() => assign(p.id)}
            className={`min-h-9 rounded-full border px-3 text-sm font-medium transition-colors disabled:opacity-50 ${
              p.id === box.playerId ? "border-accent bg-accent text-accent-ink" : "border-line bg-surface text-ink hover:bg-surface-2"
            }`}
          >
            {p.name}
          </button>
        ))}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <fieldset className="flex items-center gap-3">
          <legend className="sr-only">Apply to</legend>
          <label className="inline-flex items-center gap-1.5">
            <input type="radio" name="label-scope" checked={scope === "track"} onChange={() => setScope("track")} />
            Whole track
          </label>
          <label className="inline-flex items-center gap-1.5" title="Use when the tracker swapped two players' IDs">
            <input type="radio" name="label-scope" checked={scope === "from"} onChange={() => setScope("from")} />
            From {formatTime(atSec)} on
          </label>
        </fieldset>
        {clip && (
          <label className="inline-flex items-center gap-1.5">
            <input type="checkbox" checked={addToClip} onChange={(e) => setAddToClip(e.target.checked)} />
            Also add to the clip at {formatTime(clip.startSec)}
          </label>
        )}
        {current && (
          <>
            <button type="button" className={btn} disabled={busy} onClick={() => onFindAll(box.playerId!)}>
              Find all of {current}
            </button>
            <button type="button" className={btn} disabled={busy} onClick={() => assign(null)}>
              Clear name
            </button>
          </>
        )}
        <button
          type="button"
          className={btnDanger}
          disabled={busy}
          title="Bench, sideline or a passer-by: hide this whole track"
          onClick={onHide}
        >
          Not a player
        </button>
      </div>
    </section>
  );
}
