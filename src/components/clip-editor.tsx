"use client";

import { useState } from "react";
import { formatTime, parseTime } from "@/lib/clip-range";
import { CLIP_TAGS, TAG_LABELS, type ClipStatus, type ClipTag, type Player, type UnresolvedMention } from "@/lib/types";
import { PlayerPicker } from "./player-picker";
import { TAG_STYLES } from "@/components/tags";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";

export interface ClipFormValue {
  startSec: number;
  endSec: number;
  tag: ClipTag;
  note: string;
  coachNote: string;
  playerIds: string[];
}

/** Fields a clip can be changed by from the side list. */
export type ClipPatch = Partial<ClipFormValue> & { status?: ClipStatus; unresolved?: UnresolvedMention[] };

interface Props {
  initial: ClipFormValue;
  roster: Player[];
  /** Current video time, for the "use current time" buttons. */
  getTime?: () => number;
  saveLabel?: string;
  busy?: boolean;
  onSave: (value: ClipFormValue) => void;
  onCancel: () => void;
}

export function ClipEditor({ initial, roster, getTime, saveLabel = "Save", busy, onSave, onCancel }: Props) {
  const [start, setStart] = useState(formatTime(initial.startSec));
  const [end, setEnd] = useState(formatTime(initial.endSec));
  const [tag, setTag] = useState<ClipTag>(initial.tag);
  const [note, setNote] = useState(initial.note);
  const [coachNote, setCoachNote] = useState(initial.coachNote);
  const [playerIds, setPlayerIds] = useState(initial.playerIds);

  // The boxes show whole seconds: a time left as it was keeps its fraction.
  const startSec = start === formatTime(initial.startSec) ? initial.startSec : parseTime(start);
  const endSec = end === formatTime(initial.endSec) ? initial.endSec : parseTime(end);
  const timesValid = startSec !== null && endSec !== null && endSec > startSec;

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (timesValid) onSave({ startSec, endSec, tag, note: note.trim(), coachNote: coachNote.trim(), playerIds });
      }}
    >
      <div className="grid grid-cols-[repeat(auto-fit,minmax(13rem,1fr))] gap-3">
        {(
          [
            ["Start", start, setStart],
            ["End", end, setEnd],
          ] as const
        ).map(([label, value, set]) => (
          <label key={label} className="block text-sm font-medium">
            {label}
            <div className="mt-1 flex gap-1.5">
              <Input
                className="tnum font-mono"
                inputMode="numeric"
                value={value}
                onChange={(e) => set(e.target.value)}
                aria-invalid={parseTime(value) === null}
              />
              {/* Nudge by a second without retyping; nothing below 0:00. */}
              {([-1, 1] as const).map((d) => (
                <Button variant="outline"
                  key={d}
                  type="button"
                  className="px-2 tabular-nums"
                  aria-label={`${label} 1 second ${d < 0 ? "earlier" : "later"}`}
                  disabled={parseTime(value) === null}
                  onClick={() => set(formatTime(Math.max(0, (parseTime(value) ?? 0) + d)))}
                >
                  {d < 0 ? "−1" : "+1"}
                </Button>
              ))}
              {getTime && (
                <Button variant="outline" type="button" className="px-2.5" title={`Use current video time for ${label.toLowerCase()}`} onClick={() => set(formatTime(getTime()))}>
                  Now
                </Button>
              )}
            </div>
          </label>
        ))}
      </div>
      {!timesValid && <p className="text-sm text-negative">End must be after start, like 1:23.</p>}

      <fieldset>
        <legend className="mb-1 text-sm font-medium">Tag</legend>
        <div className="grid grid-cols-3 gap-1.5">
          {CLIP_TAGS.map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={tag === t}
              onClick={() => setTag(t)}
              className={`min-h-10 rounded-lg border px-2 text-sm font-medium transition-colors ${
                tag === t ? `border-transparent ${TAG_STYLES[t].bg} ${TAG_STYLES[t].text} ring-2 ring-current` : "border-border bg-card hover:bg-muted"
              }`}
            >
              {TAG_LABELS[t]}
            </button>
          ))}
        </div>
      </fieldset>

      <label className="block text-sm font-medium">
        Note
        <Textarea
          className="mt-1 min-h-20 py-2"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="What should the player take from this?"
          maxLength={2000}
        />
      </label>

      <label className="block text-sm font-medium">
        Coach note <span className="font-normal text-muted-foreground">(players never see this)</span>
        <Textarea
          className="mt-1 min-h-14 border-dashed py-2"
          value={coachNote}
          onChange={(e) => setCoachNote(e.target.value)}
          placeholder="Private: for you and other coaches"
          maxLength={2000}
        />
      </label>

      <div>
        <p className="mb-1 text-sm font-medium">Players</p>
        <PlayerPicker roster={roster} selected={playerIds} onChange={setPlayerIds} />
      </div>

      <div className="flex gap-2">
        <Button type="submit" disabled={!timesValid || busy}>
          {saveLabel}
        </Button>
        <Button variant="outline" type="button" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
