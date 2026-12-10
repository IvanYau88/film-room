"use client";

import { useEffect, useRef, useState } from "react";
import { likelyFor, photosFor } from "./likely-cache";
import { formatTime } from "@/lib/clip-range";
import type { Clip, Player } from "@/lib/types";
import type { SuggestionOption } from "@/tracking/labels";
import type { OverlayBox } from "@/tracking/types";
import { btn, btnDanger, btnPrimary } from "./ui";
import { useNamingKeys } from "./use-naming-keys";

export type LabelScope = "track" | "from";

interface Props {
  filmId: string;
  /** Changes whenever a name does: the shortlist is cached per version (`likely-cache.ts`). */
  likelyVersion?: number;
  /** The tracking run, for the pictures of this track and of the suggested players. */
  runId?: string;
  /** The page shows this person magnified from the video above the panel, so the track's strip is left out. */
  livePicture?: boolean;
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
  /** Mark the whole track as the other team, or take the mark off. */
  onOpponent: (opponent: boolean) => void;
  onCancel: () => void;
  /** "Not them" for the name proposed first (key N), when the panel offers it. */
  onNotThem?: (playerId: string) => void;
  /** Put the cursor in the roster filter on opening (with a mouse); off in "Name players", where keys answer. */
  focusFilter?: boolean;
}

/** "Who is this?": name a tracked box from the roster. */
export function TrackIdentify({ filmId, likelyVersion = 0, runId, livePicture = false, box, atSec, roster, clip, busy, onAssign, onFindAll, onHide, onOpponent, onCancel, onNotThem, focusFilter = true }: Props) {
  const [scope, setScope] = useState<LabelScope>("track");
  const [addToClip, setAddToClip] = useState(true);
  const names = new Map(roster.map((p) => [p.id, p.name]));
  const current = box.playerId ? names.get(box.playerId) : undefined;
  // A sure suggestion is one button; an unsure one offers its two players, side by side.
  const options = [box.suggestion, box.suggestion?.alternative]
    .filter((o): o is SuggestionOption => Boolean(o) && names.has(o!.playerId))
    .map((o) => ({ ...o, name: names.get(o.playerId)! }));
  const assign = (id: string | null) => onAssign(id, scope, Boolean(clip) && addToClip && id !== null);
  useEffect(() => {
    assignRef.current = assign;
  });
  const [filter, setFilter] = useState("");
  // Unnamed with no sure name: the three likeliest players, to pick from in one click.
  const [likely, setLikely] = useState<string[]>([]);
  const wantsLikely = !current && !box.opponent && options.length < 2;
  useEffect(() => {
    if (!wantsLikely) return;
    let live = true;
    likelyFor(filmId, likelyVersion, box.trackId)
      .then((players) => live && setLikely(players))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [filmId, likelyVersion, box.trackId, wantsLikely]);
  const shortlisted = likely.filter((id) => names.has(id) && !options.some((o) => o.playerId === id));
  // A picture of each suggested player (their longest named track here), to compare with this one.
  const [photos, setPhotos] = useState<Record<string, number>>({});
  useEffect(() => {
    if (!runId) return;
    let live = true;
    photosFor(filmId, likelyVersion)
      .then((r) => live && r.runId === runId && setPhotos(r.photos))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [filmId, likelyVersion, runId]);
  const thumb = (trackId: number) => `/api/films/${filmId}/tracking/thumbs/${trackId}?run=${runId}`;
  const face = (playerId: string) =>
    runId && photos[playerId] !== undefined ? (
      // eslint-disable-next-line @next/next/no-img-element -- a tiny JPEG from our own API; next/image would only re-encode it
      <img
        src={thumb(photos[playerId]!)}
        alt=""
        className="h-10 w-auto rounded-sm"
        onError={(e) => (e.currentTarget.style.display = "none")}
      />
    ) : null;
  // Keys 1 to 3 pick the buttons in the order shown: the suggestion(s), then the likely players.
  const quick = current ? [] : [...options.map((o) => o.playerId), ...shortlisted].slice(0, 3);
  const keyHint = (playerId: string) => {
    const k = quick.indexOf(playerId);
    return k < 0 ? null : <kbd className="ml-1 rounded border border-current/40 px-1 text-[10px] opacity-70">{k + 1}</kbd>;
  };
  // Enter takes the first name offered (what the filter's Enter does with nothing typed), N turns it down.
  const proposed = quick[0];
  useNamingKeys(
    busy || !proposed
      ? null
      : { yes: () => assign(proposed), ...(onNotThem ? { not: () => onNotThem(proposed) } : {}) },
  );
  const assignRef = useRef<(id: string) => void>(() => {});
  const quickRef = useRef<string[]>([]);
  useEffect(() => {
    quickRef.current = quick;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (busy || e.altKey || e.ctrlKey || e.metaKey) return;
      const typing = e.target instanceof HTMLInputElement && e.target.value !== "";
      const k = Number(e.key);
      const list = quickRef.current;
      if (!typing && k >= 1 && k <= list.length) {
        e.preventDefault();
        assignRef.current(list[k - 1]!);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy]);
  const [swapping, setSwapping] = useState(false);
  const filterRef = useRef<HTMLInputElement>(null);
  // The roster in alphabetical order, so every name stays in the same place from one box to the next (the
  // likeliest players are the "Likely" picks above, keys 1 to 3); typing narrows the list, and Enter picks
  // the first.
  const ordered = [...roster].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }));
  const wanted = filter.trim().toLowerCase();
  const shown = wanted ? ordered.filter((p) => p.name.toLowerCase().includes(wanted)) : ordered;
  // With a mouse and keyboard, typing a name right away is the quick way; on a phone it would only pop the keyboard.
  useEffect(() => {
    if (focusFilter && window.matchMedia?.("(pointer: fine)").matches) filterRef.current?.focus();
  }, [focusFilter]);
  const startSwap = () => {
    setSwapping(true);
    setScope("from");
    filterRef.current?.focus();
  };

  return (
    <section aria-label="Who is this?" className="glass glass-accent rounded-xl p-3">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold">
          {current ? `Track ${box.trackId}: ${current}` : box.opponent ? `Track ${box.trackId}: opponent` : "Who is this?"}{" "}
          <span className="font-normal text-soft">
            {current || box.opponent ? "" : `Track ${box.trackId}, `}at {formatTime(atSec)}
          </span>
        </h2>
        <button type="button" className="text-sm font-medium text-soft hover:text-ink" onClick={onCancel}>
          Close
        </button>
      </div>

      {box.opponent && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <span className="text-sm text-soft">Marked as the other team for the whole track, so it is never offered a name.</span>
          <button type="button" className={btn} disabled={busy} onClick={() => onOpponent(false)}>
            Not an opponent
          </button>
        </div>
      )}

      {runId && !livePicture && (
        <div className="mb-3">
          {/* eslint-disable-next-line @next/next/no-img-element -- a tiny JPEG from our own API; next/image would only re-encode it */}
          <img
            src={thumb(box.trackId)}
            alt={`Track ${box.trackId} at three moments`}
            className="h-32 w-auto rounded"
            style={{ imageRendering: "auto" }}
            onError={(e) => (e.currentTarget.parentElement!.style.display = "none")}
          />
        </div>
      )}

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
              {face(o.playerId)}
              {options.length > 1 ? o.name : `Yes, it's ${o.name}`}
              <span className="font-normal opacity-80">(continues their earlier box)</span>
              {keyHint(o.playerId)}
            </button>
          ))}
        </div>
      )}

      {shortlisted.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2" role="group" aria-label="Likely players">
          <span className="text-sm font-medium text-soft">{options.length ? "Or" : "Likely"}:</span>
          {shortlisted.map((id) => (
            <button key={id} type="button" className={`${btn} w-full sm:w-auto`} disabled={busy} onClick={() => assign(id)}>
              {face(id)}
              {names.get(id)}
              {keyHint(id)}
            </button>
          ))}
        </div>
      )}

      {onNotThem && proposed && !current && (
        <div className="mb-3">
          <button type="button" className={btn} disabled={busy} onClick={() => onNotThem(proposed)}>
            Not {names.get(proposed)}
            <kbd className="ml-1 rounded border border-current/40 px-1 text-[10px] opacity-70">N</kbd>
          </button>
        </div>
      )}

      {swapping && (
        <p className="mb-2 text-sm font-medium">
          From {formatTime(atSec)} on, this track is:
        </p>
      )}
      <input
        ref={filterRef}
        type="search"
        className="mb-2 min-h-9 w-full max-w-xs rounded-lg border border-line bg-surface px-2 text-sm text-ink"
        placeholder={quick.length ? "Type a name, or press 1 to 3" : "Type a name, Enter to pick"}
        aria-label="Filter the roster"
        value={filter}
        disabled={busy}
        onChange={(e) => setFilter(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !wanted && quick.length > 0) {
            // Nothing typed: Enter takes the first button (a sure suggestion, or the likeliest player).
            e.preventDefault();
            assign(quick[0]!);
          } else if (e.key === "Enter" && shown.length > 0) {
            e.preventDefault();
            assign(shown[0]!.id);
          } else if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          }
        }}
      />
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Roster">
        {shown.map((p) => (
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
        {shown.length === 0 && <span className="text-sm text-soft">No one on the roster matches &ldquo;{filter}&rdquo;.</span>}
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
        {current && !swapping && (
          <button
            type="button"
            className={btn}
            disabled={busy}
            title={`The tracker swapped players here: name who this track is from ${formatTime(atSec)} on; ${current} keeps the part before`}
            onClick={startSwap}
          >
            Swap here
          </button>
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
        {!current && !box.opponent && (
          <button
            type="button"
            className={btn}
            disabled={busy}
            title="The other team in a game: keep this whole track on screen and in the field numbers, but never suggest a name for it"
            onClick={() => onOpponent(true)}
          >
            Opponent
          </button>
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
