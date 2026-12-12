"use client";

import { useCallback, useState } from "react";
import { useApi } from "@/hooks/use-load";
import { api } from "@/lib/api";
import { formatTime } from "@/lib/clip-range";
import type { Player } from "@/lib/types";
import type { FindCandidate, FindList } from "@/tracking/types";
import { Button } from "@/components/ui/button";

interface Props {
  filmId: string;
  playerId: string;
  name: string;
  /** For "Someone else": naming a row as another player. */
  roster: Player[];
  /** Show this moment of the film with the track picked out (YouTube seconds). */
  onShow: (trackId: number, atSec: number) => void;
  /** Names changed: the overlay and throws reload. */
  onNamed: () => void;
  onClose: () => void;
}

const percent = (p: number) => `${Math.round(p * 100)}%`;

/**
 * "Find all of <name>": every likely track of a named player across the film, most likely first, with a
 * picture of each. The coach rejects the wrong ones and accepts the rest; nothing is named without a click.
 */
export function FindAll({ filmId, playerId, name, roster, onShow, onNamed, onClose }: Props) {
  const finding = useApi<FindList>(`/api/films/${filmId}/tracking/find?player=${playerId}`, { failure: "Could not look for the player" });
  const list = finding.data ?? null;
  const setList = finding.set;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // An action's error, else the load's.
  const shownError = error ?? finding.error;
  const [showConflicts, setShowConflicts] = useState(false);
  const [found, setFound] = useState(0);

  const answer = useCallback(
    async (accept: number[], reject: number[]) => {
      setBusy(true);
      setError(null);
      try {
        const next = await api<FindList>(`/api/films/${filmId}/tracking/find`, { body: { playerId, accept, reject } });
        setList(next);
        if (accept.length) {
          setFound((n) => n + accept.length);
          onNamed();
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not save");
      } finally {
        setBusy(false);
      }
    },
    [filmId, playerId, onNamed, setList],
  );

  /** A row that is somebody else the coach recognises: name its whole track as them, then look again. */
  const nameElse = useCallback(
    async (c: FindCandidate, other: string) => {
      setBusy(true);
      setError(null);
      try {
        await api(`/api/films/${filmId}/tracking/labels`, {
          method: "PUT",
          body: { trackId: c.trackId, playerId: other, scope: "track", atSec: c.firstT },
        });
        onNamed();
        setList(await api<FindList>(`/api/films/${filmId}/tracking/find?player=${playerId}`));
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not save");
      } finally {
        setBusy(false);
      }
    },
    [filmId, playerId, onNamed, setList],
  );
  const others = roster.filter((p) => p.id !== playerId);

  const likely = list?.candidates.filter((c) => c.likely && c.conflictsWith === null) ?? [];
  const maybe = list?.candidates.filter((c) => !c.likely && c.conflictsWith === null) ?? [];
  const conflicts = list?.candidates.filter((c) => c.conflictsWith !== null) ?? [];

  return (
    <section aria-label={`Find all of ${name}`} className="panel panel-focus rounded-xl p-3">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold">
          Find all of {name}
          {list && (
            <span className="font-normal text-muted-foreground">
              {" "}
              {list.namedTracks} track{list.namedTracks === 1 ? "" : "s"} named{found ? `, ${found} just now` : ""}
            </span>
          )}
        </h2>
        <button type="button" className="text-sm font-medium text-muted-foreground hover:text-foreground" onClick={onClose}>
          Close
        </button>
      </div>

      {shownError && (
        <p role="alert" className="mb-2 text-sm text-negative">
          {shownError}
        </p>
      )}
      {!list && !shownError && <p className="text-sm text-muted-foreground">Looking through the film…</p>}

      {list && (
        <>
          {list.noLook && (
            <p className="mb-2 text-sm text-muted-foreground">
              This film&apos;s tracking does not say how players look, so only tracks right after {name}&apos;s named ones can be
              found. Tracking the film again adds it.
            </p>
          )}
          {likely.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No more likely tracks of {name}.{" "}
              {maybe.length > 0 ? "Check the less likely ones below." : "Name another of their tracks to find more."}
            </p>
          ) : (
            <>
              <p className="mb-2 text-sm text-muted-foreground">
                Most likely first. Reject any that are not {name}, or pick who it is under Someone else; then accept the rest, or
                use Yes to here on the last row you checked.
              </p>
              <ul className="@container max-h-[28rem] space-y-1.5 overflow-y-auto pr-1">
                {likely.map((c, k) => (
                  <FindRow
                    key={c.trackId}
                    c={c}
                    filmId={filmId}
                    runId={list.runId}
                    busy={busy}
                    others={others}
                    onShow={onShow}
                    onAnswer={answer}
                    onElse={(other) => void nameElse(c, other)}
                    onUpTo={
                      k > 0
                        ? () =>
                            void answer(
                              likely.slice(0, k + 1).map((x) => x.trackId),
                              [],
                            )
                        : undefined
                    }
                    upToCount={k + 1}
                  />
                ))}
              </ul>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                 
                  disabled={busy}
                  onClick={() =>
                    void answer(
                      likely.map((c) => c.trackId),
                      [],
                    )
                  }
                >
                  Accept all {likely.length}
                </Button>
                <span className="text-sm text-muted-foreground">Names every track in the list as {name}.</span>
              </div>
            </>
          )}
          {maybe.length > 0 && (
            <div className="mt-4">
              <h3 className="mb-1 text-sm font-semibold">Less likely</h3>
              <p className="mb-2 text-sm text-muted-foreground">
                Not in Accept all. Each Yes shows the site more of how {name} looks, and the list above is found again.
              </p>
              <ul className="@container max-h-72 space-y-1.5 overflow-y-auto pr-1">
                {maybe.map((c) => (
                  <FindRow
                    key={c.trackId}
                    c={c}
                    filmId={filmId}
                    runId={list.runId}
                    busy={busy}
                    others={others}
                    onShow={onShow}
                    onAnswer={answer}
                    onElse={(other) => void nameElse(c, other)}
                  />
                ))}
              </ul>
            </div>
          )}
          {conflicts.length > 0 && (
            <div className="mt-3 text-sm">
              <button
                type="button"
                className="font-medium text-primary underline"
                aria-expanded={showConflicts}
                onClick={() => setShowConflicts((s) => !s)}
              >
                {showConflicts ? "Hide" : "Show"} {conflicts.length} more on screen at the same time as one above
              </button>
              {showConflicts && (
                <ul className="@container mt-2 max-h-72 space-y-1.5 overflow-y-auto pr-1">
                  {conflicts.map((c) => (
                    <FindRow
                    key={c.trackId}
                    c={c}
                    filmId={filmId}
                    runId={list.runId}
                    busy={busy}
                    others={others}
                    onShow={onShow}
                    onAnswer={answer}
                    onElse={(other) => void nameElse(c, other)}
                  />
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}

export function FindRow({
  c,
  filmId,
  runId,
  busy,
  others,
  onShow,
  onAnswer,
  onElse,
  onUpTo,
  upToCount = 1,
}: {
  c: FindCandidate;
  filmId: string;
  runId: string;
  busy: boolean;
  /** The rest of the roster, for "Someone else". */
  others: Player[];
  onShow: (trackId: number, atSec: number) => void;
  onAnswer: (accept: number[], reject: number[]) => Promise<void>;
  onElse: (playerId: string) => void;
  /** Accept this row and every likely row above it (the coach checked down to here). */
  onUpTo?: () => void;
  upToCount?: number;
}) {
  const [missing, setMissing] = useState(false);
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-card/70 p-1.5 @2xl:flex-nowrap @2xl:pr-2">
      <button
        type="button"
        className="flex h-16 w-28 shrink-0 items-center justify-center overflow-hidden rounded-md bg-black/80 @2xl:w-36"
        title="Show this moment"
        onClick={() => onShow(c.trackId, Math.min(c.firstT + 0.5, c.lastT))}
      >
        {missing ? (
          <span className="text-xs text-white/70">No picture</span>
        ) : (
          // eslint-disable-next-line @next/next/no-img-element -- a tiny JPEG from our own API; next/image would only re-encode it
          <img
            src={`/api/films/${filmId}/tracking/thumbs/${c.trackId}?run=${runId}`}
            alt={`Track ${c.trackId}`}
            width={144}
            height={64}
            className="block h-full w-full object-contain"
            loading="lazy"
            onError={() => setMissing(true)}
          />
        )}
      </button>
      <div className="min-w-0 flex-1 text-sm">
        <button
          type="button"
          className="whitespace-nowrap font-medium tabular-nums hover:underline"
          onClick={() => onShow(c.trackId, Math.min(c.firstT + 0.5, c.lastT))}
        >
          {formatTime(c.firstT)} to {formatTime(c.lastT)}
        </button>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          <span className="h-1.5 w-16 overflow-hidden rounded-full bg-muted" aria-hidden>
            <span className="block h-full rounded-full bg-primary" style={{ width: percent(c.score) }} />
          </span>
          <span className="tabular-nums">{percent(c.score)}</span>
          <span>
            {c.via === "number" && c.number
              ? `#${c.number.read} read ${c.number.votes} ${c.number.votes === 1 ? "time" : "times"}${c.score < 0.5 ? ", another track shows it at the same time" : ""}`
              : c.via === "continues"
                ? "carries on from a named track"
                : "looks alike"}
          </span>
        </div>
      </div>
      <div className="flex w-full flex-wrap gap-1.5 @2xl:w-auto @2xl:shrink-0 [&>button]:flex-1 @2xl:[&>button]:flex-none">
        <select
          className="min-h-9 rounded-lg border border-border bg-card px-2 text-sm text-foreground"
          disabled={busy}
          aria-label={`Someone else: name track ${c.trackId} as`}
          value=""
          onChange={(e) => e.target.value && onElse(e.target.value)}
        >
          <option value="">Someone else…</option>
          {others.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <Button variant="outline"
          type="button"
         
          disabled={busy}
          aria-label={`Not them: track ${c.trackId}`}
          onClick={() => void onAnswer([], [c.trackId])}
        >
          Not them
        </Button>
        <Button
          type="button"
         
          disabled={busy}
          aria-label={`Yes: track ${c.trackId}`}
          onClick={() => void onAnswer([c.trackId], [])}
        >
          Yes
        </Button>
        {onUpTo && (
          <Button variant="outline"
            type="button"
           
            disabled={busy}
            title={`Name this row and the ${upToCount - 1} above it`}
            aria-label={`Yes to here: the top ${upToCount} rows`}
            onClick={onUpTo}
          >
            Yes to here ({upToCount})
          </Button>
        )}
      </div>
    </li>
  );
}
