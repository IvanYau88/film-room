"use client";

import { useState } from "react";
import { formatRange } from "@/lib/clip-range";
import type { Clip, Player, UnresolvedMention } from "@/lib/types";
import { ClipEditor, type ClipPatch } from "./clip-editor";
import { btn, btnDanger, btnPrimary, PlayIcon, TAG_STYLES, TagBadge } from "./ui";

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
    <div className="rounded-lg border border-coaching/40 bg-coaching-bg p-2.5 text-sm">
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
          <button key={p.id} type="button" className={`${btn} min-h-9`} onClick={() => onPick(p.id)}>
            {p.name}
          </button>
        ))}
        <select
          aria-label={`Pick the player for ${mention.mention}`}
          className="min-h-9 field w-auto px-2 text-base sm:text-sm"
          value=""
          onChange={(e) => e.target.value && onPick(e.target.value)}
        >
          <option value="">Someone else...</option>
          {roster.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <button type="button" className={`${btn} min-h-9`} onClick={onIgnore}>
          Skip
        </button>
      </div>
    </div>
  );
}

export function ClipCard({ clip, roster, active, busy, hidePlayers, getTime, onPlay, onAccept, onSave, onDelete, onDuplicate, editOnMount = false, onFollow, followLabel = "Follow player", isNew, onCopyLink, selected = false, onToggleSelect }: Props) {
  const [editing, setEditing] = useState(editOnMount);
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const pending = clip.status === "pending";
  const names = clip.playerIds.map((id) => roster.find((p) => p.id === id)?.name).filter(Boolean) as string[];

  if (editing && onSave) {
    return (
      <li className="glass rounded-xl p-3">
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

  return (
    <li
      className={`glass rounded-xl border-l-4 p-3 ${TAG_STYLES[clip.tag].bar} ${
        active ? "border-accent ring-2 ring-accent/30" : "border-line"
      } ${pending ? "border-dashed" : ""}`}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        {onToggleSelect && (
          <input
            type="checkbox"
            className="size-4 accent-[var(--color-accent)]"
            checked={selected}
            onChange={() => onToggleSelect(clip)}
            aria-label={`Select clip ${formatRange({ start: clip.startSec, end: clip.endSec })}`}
          />
        )}
        <button
          type="button"
          onClick={() => onPlay(clip)}
          className="tnum -ml-1 inline-flex min-h-9 items-center gap-2 rounded-lg px-2 font-mono text-sm font-medium hover:bg-surface-2"
          aria-label={`Play clip ${formatRange({ start: clip.startSec, end: clip.endSec })}`}
        >
          <PlayIcon />
          {formatRange({ start: clip.startSec, end: clip.endSec })}
        </button>
        <TagBadge tag={clip.tag} />
        {isNew && (
          <span data-new className="rounded-full bg-accent px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-accent-ink">
            New
          </span>
        )}
        {onCopyLink && (
          <button
            type="button"
            className="ml-auto min-h-9 rounded-lg px-2 text-xs font-medium text-soft hover:bg-surface-2 hover:text-ink"
            onClick={() =>
              void onCopyLink(clip).then((ok) => {
                setCopied(ok ? "yes" : "no");
                setTimeout(() => setCopied(null), 2000);
              })
            }
            aria-live="polite"
          >
            {copied === "yes" ? "Link copied" : copied === "no" ? "Could not copy" : "Copy link"}
          </button>
        )}
        {pending && <span className="text-xs font-medium text-soft">{clip.source === "voice" ? "Drafted from your voice" : clip.source === "tracking" ? "Drafted from a tracked throw" : "Needs review"}</span>}
      </div>

      {clip.note && <p className="mt-1.5 text-[15px] leading-snug">{clip.note}</p>}
      {clip.coachNote && (
        <p className="mt-1.5 rounded-lg border border-dashed border-line bg-surface-2 px-2.5 py-1.5 text-sm leading-snug">
          <span className="font-semibold">Coach note: </span>
          {clip.coachNote}
        </p>
      )}
      {pending && clip.transcript && clip.transcript !== clip.note && (
        <p className="mt-1 text-sm italic text-soft">You said: “{clip.transcript}”</p>
      )}

      {!hidePlayers && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {names.length === 0 && clip.unresolved.length === 0 && <span className="text-sm text-soft">No players yet</span>}
          {names.map((n) => (
            <span key={n} className="rounded-full bg-surface-2 px-2.5 py-0.5 text-sm font-medium">
              {n}
            </span>
          ))}
        </div>
      )}

      {onSave && clip.unresolved.length > 0 && (
        <div className="mt-2 space-y-2">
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

      {(onAccept || onSave || onDelete || onFollow) && (
        <div className="mt-3 flex flex-wrap gap-2">
          {pending && onAccept && (
            <button type="button" className={btnPrimary} disabled={busy} onClick={() => onAccept(clip)}>
              Accept
            </button>
          )}
          {onSave && (
            <button type="button" className={btn} disabled={busy} onClick={() => setEditing(true)}>
              Edit
            </button>
          )}
          {onDuplicate && !pending && (
            <button type="button" className={btn} disabled={busy} onClick={() => onDuplicate(clip)} title="Make a copy of this clip to tag differently">
              Duplicate
            </button>
          )}
          {onFollow && (
            <button type="button" className={btn} onClick={() => onFollow(clip)} title="Play this clip zoomed in on a tracked player">
              {followLabel}
            </button>
          )}
          {onDelete && (
            <button type="button" className={btnDanger} disabled={busy} onClick={() => onDelete(clip)}>
              {pending ? "Dismiss" : "Delete"}
            </button>
          )}
        </div>
      )}
    </li>
  );
}
