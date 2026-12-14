"use client";

import { useEffect, useRef } from "react";
import { formatTime } from "@/lib/clip-range";
import type { OddName } from "@/tracking/odd-names";
import type { QueueItem } from "@/tracking/queue";
import { Fold } from "./fold";
import { Key, useNamingKeys } from "./use-naming-keys";
import { Button } from "@/components/ui/button";

/** Where "Name players" is in this sitting: the queue as last fetched, the item shown, and the answers so far. */
export interface QueueState {
  items: QueueItem[];
  at: number;
  /** Unnamed tracks worth a click left on the film, and their seconds. */
  remaining: number;
  remainingSec: number;
  /** Unnamed tracks the guess is very sure are the other team. */
  likelyOpponents: { trackIds: number[]; seconds: number };
  named: number;
  checked: number;
  /** Tracks skipped in this sitting: not offered again until it starts over. */
  skipped: number[];
  /** Fetching the queue again after an answer. */
  loading: boolean;
}

export const currentItem = (q: QueueState | null): QueueItem | null => (q && !q.loading ? (q.items[q.at] ?? null) : null);

const minutes = (sec: number) => (sec >= 90 ? `${Math.round(sec / 60)} min` : `${Math.round(sec)} s`);

/**
 * "Name players": the main way to name a film. It steps through names that look wrong, then unnamed tracks,
 * the ones that name the most film first (`queue.ts`); each opens paused with the person magnified and the
 * question beside it. This panel starts it and keeps the count.
 */
export function NamePlayers({
  state,
  busy,
  error,
  onStart,
  onStop,
  onMarkLikely,
  undoCount,
  onUndoLikely,
}: {
  state: QueueState | null;
  busy: boolean;
  error: string | null;
  onStart: () => void;
  onStop: () => void;
  onMarkLikely: (trackIds: number[]) => void;
  /** Tracks the last "Mark likely other team" marked, which Undo takes back. */
  undoCount: number;
  onUndoLikely: () => void;
}) {
  const current = currentItem(state);
  return (
    <Fold id="name-players" label="Name players" className="text-sm" title={<h3 className="font-semibold text-foreground">Name players</h3>}>
      <div className="mt-2 space-y-2">
        <p className="text-xs text-muted-foreground">
          One person at a time, paused and magnified: names that look wrong first, then the unnamed tracks that name the most
          film per click, with the ones that look like the other team last. After you name someone, the next piece of the same player comes straight after. Pick with keys 1 to
          3 or from the roster.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant={state ? "outline" : "default"} type="button" disabled={busy} onClick={onStart}>
            {state ? "Start again" : "Name players"}
          </Button>
          {state && (
            <Button variant="outline" type="button" onClick={onStop}>
              Stop
            </Button>
          )}
        </div>
        {state && (
          <p className="text-muted-foreground" role="status">
            This sitting: {state.named} named, {state.checked} checked. Left: {state.remaining} unnamed tracks,{" "}
            {minutes(state.remainingSec)}.
          </p>
        )}
        {state && state.likelyOpponents.trackIds.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-muted-foreground">
              Probably the other team (by looks and shirt colour): {state.likelyOpponents.trackIds.length} tracks,{" "}
              {minutes(state.likelyOpponents.seconds)}.
            </span>
            <Button variant="outline" type="button" disabled={busy} onClick={() => onMarkLikely(state.likelyOpponents.trackIds)}>
              Mark them other team
            </Button>
          </div>
        )}
        {undoCount > 0 && (
          <button type="button" className="text-xs text-muted-foreground underline" disabled={busy} onClick={onUndoLikely}>
            Undo marking {undoCount} tracks as the other team
          </button>
        )}
        {state && !state.loading && !current && <p className="text-positive">Nothing left to name or check.</p>}
        {error && (
          <p className="text-negative" role="alert">
            {error}
          </p>
        )}
      </div>
    </Fold>
  );
}

/** The item being answered, next to the magnifier. */
export function QueueCard({
  item,
  names,
  busy,
  onLooksRight,
  onRename,
  onSkip,
  onShow,
  onOpponent,
}: {
  item: QueueItem;
  names: ReadonlyMap<string, string>;
  busy: boolean;
  onLooksRight: (o: OddName) => void;
  onRename: (o: OddName, playerId: string | null) => void;
  onSkip: () => void;
  onShow: () => void;
  onOpponent: () => void;
}) {
  const name = (id: string) => names.get(id) ?? "Unknown";
  const head = `${formatTime(item.startT)} · track ${item.trackId}`;
  // S skips any item; on a check, Enter is "Looks right" and N is "Not <name>". A name's Enter, N and 1 to 3
  // are the "Who is this?" panel's, which knows the names it offers.
  useNamingKeys(
    busy
      ? null
      : item.kind === "check"
        ? { yes: () => onLooksRight(item.odd), not: () => onRename(item.odd, null), skip: onSkip }
        : { skip: onSkip },
  );
  // Each new question takes the focus, so Enter answers it instead of pressing the button clicked last.
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    card.current?.focus({ preventScroll: true });
  }, [item.trackId, item.kind]);
  return (
    <div
      ref={card}
      tabIndex={-1}
      className="panel flex max-w-sm flex-col justify-between gap-2 rounded-xl border border-coaching/60 p-3 text-sm outline-none"
      aria-live="polite"
    >
      {item.kind === "check" ? (
        <>
          <p>
            <span className="text-muted-foreground">Check · {head}</span>
            <br />
            <span className="font-medium">Named {name(item.odd.playerId)}</span>, looks more like{" "}
            <span className="font-medium">{name(item.odd.likePlayerId)}</span>
          </p>
          <div className="flex flex-wrap gap-1.5">
            <Button type="button" disabled={busy} onClick={() => onLooksRight(item.odd)}>
              Looks right
            </Button>
            <Button variant="outline" type="button" disabled={busy} onClick={() => onRename(item.odd, item.odd.likePlayerId)}>
              It&rsquo;s {name(item.odd.likePlayerId)}
            </Button>
            <Button variant="outline" type="button" disabled={busy} onClick={() => onRename(item.odd, null)}>
              Not {name(item.odd.playerId)}
            </Button>
          </div>
        </>
      ) : (
        <p>
          <span className="text-muted-foreground">
            {item.follows ? "Next piece" : "Who is this?"} · {head} · {Math.round(item.unnamedSec)} s
          </span>
          <br />
          {item.likelyOpponent ? (
            <>Looks like the other team.</>
          ) : item.follows && item.suggestion ? (
            <>
              Looks like <span className="font-medium">{name(item.suggestion.playerId)}</span> carrying on.
            </>
          ) : (
            <>Pick them below: keys 1 to 3 for the likely names, or the roster.</>
          )}
        </p>
      )}
      <div className="flex flex-wrap gap-1.5">
        {item.kind === "name" && item.likelyOpponent && (
          <Button type="button" disabled={busy} onClick={onOpponent}>
            Other team
          </Button>
        )}
        <Button variant="outline" type="button" disabled={busy} onClick={onSkip}>
          Skip
        </Button>
        <Button variant="outline" type="button" disabled={busy} onClick={onShow}>
          Show again
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {item.kind === "check" ? "Someone else? Pick them in the names below." : "Not a player or the other team: the buttons below."}{" "}
        Each answer goes to the next.
      </p>
      <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground" aria-label="Keys">
        {item.kind === "check" ? (
          <>
            <span className="whitespace-nowrap">
              <Key>Enter</Key> looks right
            </span>
            <span className="whitespace-nowrap">
              <Key>N</Key> not {name(item.odd.playerId)}
            </span>
          </>
        ) : (
          <>
            <span className="whitespace-nowrap">
              <Key>Enter</Key> top pick
            </span>
            <span className="whitespace-nowrap">
              <Key>1</Key>-<Key>3</Key> choose
            </span>
            <span className="whitespace-nowrap">
              <Key>N</Key> not them
            </span>
          </>
        )}
        <span className="whitespace-nowrap">
          <Key>S</Key> skip
        </span>
      </p>
    </div>
  );
}
