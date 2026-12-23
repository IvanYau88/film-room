"use client";

import { Ellipsis } from "lucide-react";
import { useState } from "react";
import { useFlash } from "@/hooks/use-timeout";
import { formatRange, formatTime } from "@/lib/clip-range";
import type { Clip, Player, UnresolvedMention } from "@/lib/types";
import { ClipEditor, type ClipPatch } from "./clip-editor";
import { TagLabel } from "@/components/tags";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/input";
import { Menu, MenuItem } from "@/components/ui/menu";
import { cn } from "@/lib/utils";

interface Props {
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
    <div className="rounded-lg bg-coaching-bg p-3 text-[0.8125rem]">
      <p className="font-medium">
        {mention.reason === "ambiguous"
          ? `“${mention.mention}” could be more than one player.`
          : mention.reason === "near"
            ? `Heard “${mention.mention}”, which is close to ${candidates.map((p) => p.name).join(" or ")}.`
            : `“${mention.mention}” is not on the roster.`}{" "}
        Who is it?
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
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

export function ClipCard({ clip, roster, active, busy, hidePlayers, getTime, onPlay, onAccept, onSave, onDelete, onDuplicate, editOnMount = false, onFollow, followLabel = "Follow player", isNew, onCopyLink, selected = false, onToggleSelect }: Props) {
  const [editing, setEditing] = useState(editOnMount);
  const [copied, flashCopied] = useFlash<"yes" | "no">(2000);
  const pending = clip.status === "pending";
  const names = clip.playerIds.map((id) => roster.find((p) => p.id === id)?.name).filter(Boolean) as string[];

  if (editing && onSave) {
    return (
      <li className="border-t border-border p-4">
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
  const menu = !pending && (onSave || onDuplicate || onFollow || onDelete);
  const from = !pending ? null : clip.source === "voice" ? "Drafted from your voice" : clip.source === "tracking" ? "Drafted from a tracked throw" : "Needs review";

  return (
    <li
      id={`clip-${clip.id}`}
      aria-current={active || undefined}
      className={cn(
        "relative scroll-mt-14 border-t border-border px-4 py-2.5 transition-colors hover:bg-muted max-lg:scroll-mt-[55dvh]",
        active && "bg-ring/10 shadow-[inset_2px_0_0_var(--ring)] hover:bg-ring/10",
      )}
    >
      <div className="flex items-start gap-3">
        {onToggleSelect && (
          <input
            type="checkbox"
            className="relative z-10 mt-0.5 size-4 accent-[var(--color-ring)]"
            checked={selected}
            onChange={() => onToggleSelect(clip)}
            aria-label={`Select clip ${range}`}
          />
        )}
        {/* The time is the button; its click area is the whole row, under the row's other controls. */}
        <button
          type="button"
          onClick={() => onPlay(clip)}
          className="tnum min-w-11 shrink-0 text-left font-mono text-[0.8125rem] leading-5 text-muted-foreground after:absolute after:inset-0"
          aria-label={`Play clip ${range}`}
          title={range}
        >
          {formatTime(clip.startSec)}
        </button>
        <div className="min-w-0 flex-1">
          {clip.note && <p className="text-sm leading-5 font-medium text-pretty">{clip.note}</p>}
          <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[0.8125rem] leading-5 text-muted-foreground">
            <TagLabel tag={clip.tag} />
            {!hidePlayers && (names.length > 0 ? <span>{names.join(", ")}</span> : clip.unresolved.length === 0 && <span>No players yet</span>)}
            {from && <span>{from}</span>}
            {isNew && (
              <span data-new className="rounded-sm bg-primary px-1.5 text-xs leading-[1.125rem] font-medium text-primary-foreground">
                New
              </span>
            )}
          </p>
          {clip.coachNote && (
            <p className="mt-1.5 text-[0.8125rem] leading-5 text-muted-foreground">
              <span className="font-medium text-foreground">Coach note: </span>
              {clip.coachNote}
            </p>
          )}
          {pending && clip.transcript && clip.transcript !== clip.note && (
            <p className="mt-1 text-[0.8125rem] leading-5 text-muted-foreground">You said: “{clip.transcript}”</p>
          )}

          {onSave && clip.unresolved.length > 0 && (
            <div className="relative z-10 mt-2 space-y-2">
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
            <div className="relative z-10 mt-2 flex w-fit flex-wrap gap-2">
              {onAccept && (
                <Button type="button" size="sm" disabled={busy} onClick={() => onAccept(clip)}>
                  Accept
                </Button>
              )}
              {onSave && (
                <Button variant="outline" size="sm" type="button" disabled={busy} onClick={() => setEditing(true)}>
                  Edit
                </Button>
              )}
              {onDelete && (
                <Button variant="ghost" size="sm" type="button" disabled={busy} onClick={() => onDelete(clip)}>
                  Dismiss
                </Button>
              )}
            </div>
          )}
          {!menu && onFollow && (
            <Button variant="outline" size="sm" type="button" className="relative z-10 mt-2" onClick={() => onFollow(clip)} title="Play this clip zoomed in on a tracked player">
              {followLabel}
            </Button>
          )}
        </div>
        {onCopyLink && (
          <Button
            variant="ghost"
            size="sm"
            type="button"
            className="relative z-10 -my-1.5 -mr-2"
            onClick={() => void onCopyLink(clip).then((ok) => flashCopied(ok ? "yes" : "no"))}
            aria-live="polite"
          >
            {copied === "yes" ? "Link copied" : copied === "no" ? "Could not copy" : "Copy link"}
          </Button>
        )}
        {menu && (
          <Menu
            trigger={
              <Button variant="ghost" size="icon" type="button" className="relative z-10 -my-1 -mr-2" aria-label={`More for clip ${range}`}>
                <Ellipsis aria-hidden />
              </Button>
            }
          >
            {onSave && (
              <MenuItem disabled={busy} onSelect={() => setEditing(true)}>
                Edit
              </MenuItem>
            )}
            {onDuplicate && (
              <MenuItem disabled={busy} onSelect={() => onDuplicate(clip)} title="Make a copy of this clip to tag differently">
                Duplicate
              </MenuItem>
            )}
            {onFollow && (
              <MenuItem onSelect={() => onFollow(clip)} title="Play this clip zoomed in on a tracked player">
                {followLabel}
              </MenuItem>
            )}
            {onDelete && (
              <MenuItem disabled={busy} className="text-destructive" onSelect={() => onDelete(clip)}>
                Delete
              </MenuItem>
            )}
          </Menu>
        )}
      </div>
    </li>
  );
}
