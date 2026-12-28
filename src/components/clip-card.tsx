"use client";

import { useState } from "react";
import { useFlash } from "@/hooks/use-timeout";
import { formatRange } from "@/lib/clip-range";
import type { Clip, Player, UnresolvedMention } from "@/lib/types";
import { ClipEditor, type ClipPatch } from "./clip-editor";
import { PlayIcon, TagLabel } from "@/components/tags";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/input";
import { cn } from "@/lib/utils";

interface Props {
  /** The list item's id, for a page that scrolls to it. */
  id?: string;
  clip: Clip;
  roster: Player[];
  active?: boolean;
  busy?: boolean;
  /** Hide the roster names (player pages are already about one player). */
  hidePlayers?: boolean;
  getTime?: () => number;
  onPlay: (clip: Clip) => void;
  onAccept?: (clip: Clip) => void;
  onSave?: (clip: Clip, patch: ClipPatch) => void;
  onDelete?: (clip: Clip) => void;
  /** Copy the clip (same range, kind, players and notes) to change into a second lesson from the same play. */
  onDuplicate?: (clip: Clip) => void;
  /** Open with the editor showing (a copy just made). */
  editOnMount?: boolean;
  /** Coach-only: play the clip zoomed in on a tracked player. */
  onFollow?: (clip: Clip) => void;
  /** The follow button's label: "Follow player" for the coach, "Follow me" on a player's own page. */
  followLabel?: string;
  /** Selecting clips for a bulk change: a checkbox shows when this is given. */
  selected?: boolean;
  onToggleSelect?: (clip: Clip) => void;
  /** Not played yet in this browser (player pages): marked "New". */
  isNew?: boolean;
  /** Copy a link that opens this clip (player pages); resolves to whether it worked. */
  onCopyLink?: (clip: Clip) => Promise<boolean>;
}

function UnresolvedPrompt({
  mention,
  roster,
  onPick,
  onIgnore,
}: {
  mention: UnresolvedMention;
  roster: Player[];
  onPick: (id: string) => void;
  onIgnore: () => void;
}) {
  const candidates = roster.filter((p) => mention.candidateIds.includes(p.id));
  return (
    <div className="rounded-lg bg-muted p-3 text-sm">
      <p className="font-medium">
        {mention.reason === "ambiguous"
          ? `“${mention.mention}” could be more than one player.`
          : mention.reason === "near"
            ? `Heard “${mention.mention}”, which is close to ${candidates.map((p) => p.name).join(" or ")}.`
            : `“${mention.mention}” is not on the roster.`}{" "}
        Who is it?
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {candidates.map((p) => (
          <Button variant="outline" key={p.id} type="button" className="min-h-9" onClick={() => onPick(p.id)}>
            {p.name}
          </Button>
        ))}
        <NativeSelect
          aria-label={`Pick the player for ${mention.mention}`}
          className="w-auto px-2"
          value=""
          onChange={(e) => e.target.value && onPick(e.target.value)}
        >
          <option value="">Someone else...</option>
          {roster.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </NativeSelect>
        <Button variant="outline" type="button" className="min-h-9" onClick={onIgnore}>
          Skip
        </Button>
      </div>
    </div>
  );
}

export function ClipCard({ id, clip, roster, active, busy, hidePlayers, getTime, onPlay, onAccept, onSave, onDelete, onDuplicate, editOnMount = false, onFollow, followLabel = "Follow player", isNew, onCopyLink, selected = false, onToggleSelect }: Props) {
  const [editing, setEditing] = useState(editOnMount);
  const [copied, flashCopied] = useFlash<"yes" | "no">(2000);
  const pending = clip.status === "pending";
  const names = clip.playerIds.map((id) => roster.find((p) => p.id === id)?.name).filter(Boolean) as string[];

  if (editing && onSave) {
    return (
      <li id={id} className="panel rounded-xl p-3">
        <ClipEditor
          initial={clip}
          roster={roster}
          getTime={getTime}
          busy={busy}
          onCancel={() => setEditing(false)}
          onSave={(value) => {
            onSave(clip, value);
            setEditing(false);
          }}
        />
      </li>
    );
  }

  const range = formatRange({ start: clip.startSec, end: clip.endSec });
  return (
    <li id={id} className={cn("panel @container rounded-xl p-4", active && "border-primary ring-2 ring-primary/30", pending && "border-dashed")}>
      {/* The time beside the note, and the buttons beside both, as far as the card's own width allows. */}
      <div
        className={cn(
          "grid gap-x-4 gap-y-2 @2xl:grid-cols-[minmax(8rem,max-content)_minmax(0,1fr)_auto]",
          onSave ? "@md:grid-cols-[minmax(8rem,max-content)_minmax(0,1fr)]" : "@md:grid-cols-[minmax(8rem,max-content)_minmax(0,1fr)_auto]",
        )}
      >
        <div className="-my-2 flex items-center gap-2 self-start">
          {onToggleSelect && (
            <input
              type="checkbox"
              className="size-4 accent-[var(--color-primary)]"
              checked={selected}
              onChange={() => onToggleSelect(clip)}
              aria-label={`Select clip ${range}`}
            />
          )}
          <button
            type="button"
            onClick={() => onPlay(clip)}
            className="tnum -ml-2 inline-flex min-h-9 items-center gap-2 rounded-lg px-2 font-mono text-sm whitespace-nowrap text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            aria-label={`Play clip ${range}`}
          >
            <PlayIcon />
            {range}
          </button>
        </div>

        <div className="min-w-0 space-y-1">
          {clip.note && <p className="text-base leading-5 font-medium">{clip.note}</p>}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
            <TagLabel tag={clip.tag} />
            {!hidePlayers && names.length > 0 && <span className="text-foreground">{names.join(", ")}</span>}
            {!hidePlayers && names.length === 0 && clip.unresolved.length === 0 && <span>No players yet</span>}
            {isNew && (
              <span data-new className="font-medium text-primary">
                New
              </span>
            )}
            {pending && <span>{clip.source === "voice" ? "Drafted from your voice" : clip.source === "tracking" ? "Drafted from a tracked throw" : "Needs review"}</span>}
          </div>
          {clip.coachNote && (
            <p className="text-sm">
              <span className="font-medium">Coach note: </span>
              {clip.coachNote}
            </p>
          )}
          {pending && clip.transcript && clip.transcript !== clip.note && <p className="text-sm text-muted-foreground">You said: “{clip.transcript}”</p>}
        </div>

        {!pending && (onSave || onDuplicate || onFollow || onDelete || onCopyLink) && (
          <div className={cn("-mx-2 flex flex-wrap items-center self-start @2xl:col-start-3 @2xl:-my-2", onSave ? "@md:col-start-2" : "@md:col-start-3 @md:-my-2")}>
            {onSave && (
              <Button variant="ghost" className="px-2" type="button" disabled={busy} onClick={() => setEditing(true)}>
                Edit
              </Button>
            )}
            {onDuplicate && (
              <Button variant="ghost" className="px-2" type="button" disabled={busy} onClick={() => onDuplicate(clip)} title="Make a copy of this clip to tag differently">
                Duplicate
              </Button>
            )}
            {onFollow && (
              <Button variant="ghost" className="px-2" type="button" onClick={() => onFollow(clip)} title="Play this clip zoomed in on a tracked player">
                {followLabel}
              </Button>
            )}
            {onCopyLink && (
              <Button variant="ghost" className="px-2" type="button" onClick={() => void onCopyLink(clip).then((ok) => flashCopied(ok ? "yes" : "no"))} aria-live="polite">
                {copied === "yes" ? "Link copied" : copied === "no" ? "Could not copy" : "Copy link"}
              </Button>
            )}
            {onDelete && (
              <Button variant="ghost" className="px-2 hover:text-destructive" type="button" disabled={busy} onClick={() => onDelete(clip)}>
                Delete
              </Button>
            )}
          </div>
        )}
      </div>

      {onSave && clip.unresolved.length > 0 && (
        <div className="mt-4 space-y-2">
          {clip.unresolved.map((u) => (
            <UnresolvedPrompt
              key={u.mention}
              mention={u}
              roster={roster}
              onPick={(id) =>
                onSave(clip, {
                  playerIds: [...new Set([...clip.playerIds, id])],
                  unresolved: clip.unresolved.filter((x) => x !== u),
                })
              }
              onIgnore={() => onSave(clip, { unresolved: clip.unresolved.filter((x) => x !== u) })}
            />
          ))}
        </div>
      )}

      {pending && (onAccept || onSave || onDelete) && (
        <div className="mt-4 flex flex-wrap gap-2">
          {onAccept && (
            <Button type="button" disabled={busy} onClick={() => onAccept(clip)}>
              Accept
            </Button>
          )}
          {onSave && (
            <Button variant="outline" type="button" disabled={busy} onClick={() => setEditing(true)}>
              Edit
            </Button>
          )}
          {onDelete && (
            <Button variant="ghost" type="button" disabled={busy} onClick={() => onDelete(clip)}>
              Dismiss
            </Button>
          )}
        </div>
      )}
    </li>
  );
}
