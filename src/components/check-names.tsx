"use client";

import { formatTime } from "@/lib/clip-range";
import type { OddName } from "@/tracking/odd-names";
import { btn, btnPrimary } from "./ui";

/** Where "Check names" is: the suspects, the one shown, and how many were changed. */
export interface CheckState {
  list: OddName[];
  at: number;
  fixed: number;
}

/**
 * "Check names": the named tracks that look more like another player (`odd-names.ts`). This panel starts the
 * check and says how far it is; the suspect itself is shown beside the magnifier (`OddCard`).
 */
export function CheckNames({
  state,
  busy,
  error,
  onStart,
  onStop,
}: {
  state: CheckState | null;
  busy: boolean;
  error: string | null;
  onStart: () => void;
  onStop: () => void;
}) {
  const current = state?.list[state.at];
  return (
    <details className="glass rounded-xl p-3 text-sm">
      <summary className="cursor-pointer font-semibold text-ink">Check names</summary>
      <div className="mt-2 space-y-2">
        <p className="text-xs text-soft">
          Named stretches that look more like another player than like the player&rsquo;s other names on this film, oddest
          first. Each opens paused on the video, with the question beside the magnifier; many are fine (similar clothes, or
          a track that swapped part-way).
        </p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={btn} disabled={busy} onClick={onStart}>
            {state ? "Start again" : "Check names on this film"}
          </button>
          {current && (
            <button type="button" className={btn} onClick={onStop}>
              Stop
            </button>
          )}
        </div>
        {state && state.list.length === 0 && <p className="text-soft">Nothing looks out of place.</p>}
        {current && (
          <p className="text-soft">
            {state.at + 1} of {state.list.length}: the question is beside the magnified picture above.
          </p>
        )}
        {state && state.list.length > 0 && !current && (
          <p className="text-positive" role="status">
            Done: {state.list.length} checked, {state.fixed} changed.
          </p>
        )}
        {error && (
          <p className="text-negative" role="alert">
            {error}
          </p>
        )}
      </div>
    </details>
  );
}

/** The suspect being checked, next to the magnifier: Looks right, It's <look-alike>, Not <name>, Show again. */
export function OddCard({
  state,
  names,
  busy,
  onNext,
  onRename,
  onShow,
}: {
  state: CheckState;
  names: ReadonlyMap<string, string>;
  busy: boolean;
  onNext: () => void;
  onRename: (o: OddName, playerId: string | null) => void;
  onShow: (o: OddName) => void;
}) {
  const o = state.list[state.at];
  if (!o) return null;
  const name = (id: string) => names.get(id) ?? "Unknown";
  return (
    <div className="glass flex max-w-sm flex-col justify-between gap-2 rounded-xl border border-coaching/60 p-3 text-sm" aria-live="polite">
      <p>
        <span className="text-soft">
          Check names: {state.at + 1} of {state.list.length} &middot; {formatTime(o.startT)} &middot; track {o.trackId}
        </span>
        <br />
        <span className="font-medium">Named {name(o.playerId)}</span>, looks more like{" "}
        <span className="font-medium">{name(o.likePlayerId)}</span>
      </p>
      <div className="flex flex-wrap gap-1.5">
        <button type="button" className={btnPrimary} disabled={busy} onClick={onNext}>
          Looks right
        </button>
        <button type="button" className={btn} disabled={busy} onClick={() => onRename(o, o.likePlayerId)}>
          It&rsquo;s {name(o.likePlayerId)}
        </button>
        <button type="button" className={btn} disabled={busy} onClick={() => onRename(o, null)}>
          Not {name(o.playerId)}
        </button>
        <button type="button" className={btn} disabled={busy} onClick={() => onShow(o)}>
          Show again
        </button>
      </div>
      <p className="text-xs text-soft">Someone else? Pick them in the names below: that answers it and goes to the next.</p>
    </div>
  );
}
