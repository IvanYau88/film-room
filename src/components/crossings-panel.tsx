"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { formatTime } from "@/lib/clip-range";
import type { NameConflict } from "@/tracking/conflicts";
import type { Crossing } from "@/tracking/crossings";
import type { WrongShirt } from "@/tracking/shirts";
import type { LikelySwap } from "@/tracking/swaps";
import { btn } from "./ui";

interface Props {
  filmId: string;
  /** The shot being watched, YouTube seconds. */
  shot: { start: number; end: number } | null;
  names: ReadonlyMap<string, string>;
  onGo: (t: number) => void;
  /** Swap the two tracks' names after the crossing (the earlier names were right) or before it. */
  onSwap: (s: LikelySwap, side: "after" | "before") => Promise<void>;
  /** Take the player's name off a track from a moment on (YouTube seconds). */
  onClear: (trackId: number, atSec: number) => Promise<void>;
  /** Take a name off part of a track: all of it, from `atSec` on, or until `atSec`. */
  onClearScope: (trackId: number, scope: "track" | "from" | "until", atSec: number) => Promise<void>;
}

/** The server reads at most this much at once (`.../tracking/crossings`). */
const MAX_WINDOW_SEC = 300;

/**
 * Crossings to check in the shot being watched (`src/tracking/crossings.ts`): where two players overlapped, the
 * most common place for names to swap. Check pauses just after they come apart; a swap is fixed on the box
 * with "Swap here". "Looks right" only clears the row here.
 */
export function CrossingsPanel({ filmId, shot, names, onGo, onSwap, onClear, onClearScope }: Props) {
  const [shirts, setShirts] = useState<{ teamShirt: "A" | "B" | null; flagged: WrongShirt[] } | null>(null);
  const loadShirts = async () => {
    setBusy(true);
    setError(null);
    try {
      setShirts(await api<{ teamShirt: "A" | "B" | null; flagged: WrongShirt[] }>(`/api/films/${filmId}/tracking/shirts`));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not check the shirts");
    } finally {
      setBusy(false);
    }
  };
  const shirtKey = (w: WrongShirt) => `${w.trackId}:${w.startT}`;
  const clearShirt = (w: WrongShirt) => {
    const name = names.get(w.playerId) ?? "the name";
    const [scope, at]: ["track" | "from" | "until", number] =
      w.fromTrackStart && w.toTrackEnd ? ["track", w.startT] : w.toTrackEnd ? ["from", w.startT] : ["until", w.endT];
    setBusy(true);
    setConflictNote(null);
    void onClearScope(w.trackId, scope, at)
      .then(() => {
        setShirts((s) => (s ? { ...s, flagged: s.flagged.filter((x) => shirtKey(x) !== shirtKey(w)) } : s));
        setConflictNote(`Cleared ${name} from track ${w.trackId}.`);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not clear the name"))
      .finally(() => setBusy(false));
  };
  const [conflicts, setConflicts] = useState<NameConflict[] | null>(null);
  const [conflictNote, setConflictNote] = useState<string | null>(null);
  const loadConflicts = async () => {
    setBusy(true);
    setError(null);
    try {
      setConflicts((await api<{ conflicts: NameConflict[] }>(`/api/films/${filmId}/tracking/conflicts`)).conflicts);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not look for names on two boxes");
    } finally {
      setBusy(false);
    }
  };
  const conflictKey = (c: NameConflict) => `${c.playerId}:${c.older}:${c.newer}`;
  const [swaps, setSwaps] = useState<{ checked: boolean; swaps: LikelySwap[] } | null>(null);
  const [swapDone, setSwapDone] = useState<Set<string>>(new Set());
  const [swapped, setSwapped] = useState<string | null>(null);
  const loadSwaps = async () => {
    setBusy(true);
    setError(null);
    try {
      setSwaps(await api<{ checked: boolean; swaps: LikelySwap[] }>(`/api/films/${filmId}/tracking/swaps`));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load likely swaps");
    } finally {
      setBusy(false);
    }
  };
  const swapKey = (s: LikelySwap) => `${s.a}:${s.b}:${s.startT}`;
  const swapRows = swaps?.swaps.filter((s) => !swapDone.has(swapKey(s))) ?? [];
  const [answer, setAnswer] = useState<{ forShot: number; crossings: Crossing[] } | null>(null);
  const [done, setDone] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const find = async () => {
    if (!shot) return;
    setBusy(true);
    setError(null);
    try {
      const to = Math.min(shot.end, shot.start + MAX_WINDOW_SEC);
      const res = await api<{ crossings: Crossing[] }>(`/api/films/${filmId}/tracking/crossings?from=${shot.start}&to=${to}`);
      setAnswer({ forShot: shot.start, crossings: res.crossings });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not look for crossings");
    } finally {
      setBusy(false);
    }
  };

  const who = (playerId: string | null, trackId: number) => (playerId ? (names.get(playerId) ?? "Unknown") : `track ${trackId}`);
  const key = (c: Crossing) => `${c.a}:${c.b}:${c.startT}`;
  const rows = answer && answer.forShot === shot?.start ? answer.crossings.filter((c) => !done.has(key(c))) : [];

  return (
    <details className="glass rounded-xl p-3 text-sm">
      <summary className="cursor-pointer font-semibold text-ink">Crossings</summary>
      <div className="mt-2 space-y-2">
        <p className="text-xs text-soft">
          Where two players overlapped, names can swap. Check pauses once they are apart. Likely swaps: if the names are
          wrong after the crossing, Swap after; if they are wrong before it, Swap before.
        </p>
        <button type="button" className={btn} disabled={busy} onClick={() => void loadConflicts()}>
          Same name on two boxes
        </button>
        {conflictNote && (
          <p className="text-positive" role="status">
            {conflictNote}
          </p>
        )}
        {conflicts && conflicts.length === 0 && <p className="text-soft">No player is named on two boxes at once.</p>}
        {conflicts && conflicts.length > 0 && (
          <>
            <p className="text-xs text-soft">
              One of the two tracks jumped to someone else, usually the one that was already going. Clear its name from
              here, then scrub back to where it jumped and use Swap here on it if the name was wrong before this too.
            </p>
            <ul className="space-y-1.5" aria-label="Same name on two boxes">
              {conflicts.map((c) => {
                const name = names.get(c.playerId) ?? "Unknown";
                return (
                  <li key={conflictKey(c)} className="flex flex-wrap items-center gap-2 rounded-lg border border-negative/60 p-2">
                    <span className="tnum font-mono text-soft">{formatTime(c.startT)}</span>
                    <span className="font-medium">
                      {name} on tracks {c.older} and {c.newer}
                    </span>
                    <span className="ml-auto flex gap-1.5">
                      <button type="button" className={btn} onClick={() => onGo(c.startT + 0.3)} title="Pause where both boxes carry the name">
                        Check
                      </button>
                      {[c.older, c.newer].map((trackId) => (
                        <button
                          key={trackId}
                          type="button"
                          className={btn}
                          disabled={busy}
                          title={`Track ${trackId} is not ${name} from ${formatTime(c.startT)} on: clear its name from there`}
                          onClick={() => {
                            setBusy(true);
                            setConflictNote(null);
                            void onClear(trackId, c.startT)
                              .then(() => {
                                setConflicts((list) => list?.filter((x) => conflictKey(x) !== conflictKey(c)) ?? null);
                                setConflictNote(`Cleared ${name} from track ${trackId} from ${formatTime(c.startT)} on.`);
                                onGo(c.startT + 0.3);
                              })
                              .catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not clear the name"))
                              .finally(() => setBusy(false));
                          }}
                        >
                          Not {name}: {trackId}
                        </button>
                      ))}
                    </span>
                  </li>
                );
              })}
            </ul>
          </>
        )}
        <button type="button" className={btn} disabled={busy} onClick={() => void loadShirts()}>
          Names on the other team&rsquo;s shirt
        </button>
        {shirts && shirts.teamShirt === null && (
          <p className="text-soft">
            Not enough names in one team shirt to check (this is for games in jerseys, with 10 or more named tracks).
          </p>
        )}
        {shirts?.teamShirt && shirts.flagged.length === 0 && <p className="text-soft">Every name is on a {shirts.teamShirt === "A" ? "light" : "dark"} shirt.</p>}
        {shirts?.teamShirt && shirts.flagged.length > 0 && (
          <>
            <p className="text-xs text-soft">
              Your team&rsquo;s names are on {shirts.teamShirt === "A" ? "light" : "dark"} shirts; these are on the other
              colour. Usually a swap onto the other team, sometimes a shirt read wrong in shadow. Check, then clear the
              name if it is the other team.
            </p>
            <ul className="space-y-1.5" aria-label="Names on the other team's shirt">
              {shirts.flagged.map((w) => {
                const middle = !w.fromTrackStart && !w.toTrackEnd;
                return (
                  <li key={shirtKey(w)} className="flex flex-wrap items-center gap-2 rounded-lg border border-negative/60 p-2">
                    <span className="tnum font-mono text-soft">
                      {formatTime(w.startT)} to {formatTime(w.endT)}
                    </span>
                    <span className="font-medium">
                      {names.get(w.playerId) ?? "Unknown"}, track {w.trackId}
                    </span>
                    <span className="ml-auto flex gap-1.5">
                      <button type="button" className={btn} onClick={() => onGo(w.startT + 0.5)}>
                        Check
                      </button>
                      <button
                        type="button"
                        className={btn}
                        disabled={busy || middle}
                        title={middle ? "Named only in the middle of the track: clear it on the box" : "Take the name off this stretch"}
                        onClick={() => clearShirt(w)}
                      >
                        Clear name
                      </button>
                      <button
                        type="button"
                        className={btn}
                        onClick={() => setShirts((s) => (s ? { ...s, flagged: s.flagged.filter((x) => shirtKey(x) !== shirtKey(w)) } : s))}
                      >
                        Looks right
                      </button>
                    </span>
                  </li>
                );
              })}
            </ul>
          </>
        )}
        <button type="button" className={btn} disabled={busy} onClick={() => void loadSwaps()}>
          Likely swaps in the film
        </button>
        {swaps && !swaps.checked && (
          <p className="text-soft">
            Not checked yet: run <code>tracker reid</code> on this film and upload the result again (tracker README,
            &ldquo;Looks learned from names&rdquo;).
          </p>
        )}
        {swapped && (
          <p className="text-positive" role="status">
            {swapped}
          </p>
        )}
        {swaps?.checked && swapRows.length === 0 && <p className="text-soft">No likely swaps left.</p>}
        {swapRows.length > 0 && (
          <ul className="space-y-1.5" aria-label="Likely swaps">
            {swapRows.map((s) => (
              <li key={swapKey(s)} className="flex flex-wrap items-center gap-2 rounded-lg border border-coaching/60 p-2">
                <span className="tnum font-mono text-soft">{formatTime(s.startT)}</span>
                <span className="font-medium">
                  {who(s.playerA, s.a)} × {who(s.playerB, s.b)}
                </span>
                <span className="text-xs text-soft">{Math.round((1 - s.ratio) * 100)}% sure</span>
                <span className="ml-auto flex gap-1.5">
                  <button type="button" className={btn} onClick={() => onGo(s.checkT)} title="Pause just after they come apart">
                    Check
                  </button>
                  {(["after", "before"] as const).map((side) => (
                    <button
                      key={side}
                      type="button"
                      className={btn}
                      disabled={busy}
                      title={
                        side === "after"
                          ? "The names were right before the crossing: swap them from just after it"
                          : "The names are right after the crossing: swap them before it"
                      }
                      onClick={() => {
                        setBusy(true);
                        setSwapped(null);
                        void onSwap(s, side)
                          .then(() => {
                            setSwapDone((d) => new Set(d).add(swapKey(s)));
                            setSwapped(
                              `Swapped ${who(s.playerA, s.a)} and ${who(s.playerB, s.b)} ${side} ${formatTime(s.checkT)}.`,
                            );
                            // Show the result where the names changed.
                            onGo(side === "after" ? s.checkT + 0.5 : Math.max(0, s.startT - 1));
                          })
                          .catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not swap the names"))
                          .finally(() => setBusy(false));
                      }}
                    >
                      Swap {side}
                    </button>
                  ))}
                  <button type="button" className={btn} onClick={() => setSwapDone((d) => new Set(d).add(swapKey(s)))}>
                    Looks right
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
        <button type="button" className={btn} disabled={busy || !shot} onClick={() => void find()}>
          {shot ? `Find crossings in this shot (${formatTime(shot.start)})` : "Play a shot to look for crossings"}
        </button>
        {error && (
          <p className="text-negative" role="alert">
            {error}
          </p>
        )}
        {answer && answer.forShot === shot?.start && rows.length === 0 && (
          <p className="text-soft">{answer.crossings.length ? "All checked." : "No crossings of named players in this shot."}</p>
        )}
        {rows.length > 0 && (
          <ul className="space-y-1.5" aria-label="Crossings">
            {rows.map((c) => (
              <li key={key(c)} className="flex flex-wrap items-center gap-2 rounded-lg border border-line p-2">
                <span className="tnum font-mono text-soft">{formatTime(c.startT)}</span>
                <span className="font-medium">
                  {who(c.playerA, c.a)} × {who(c.playerB, c.b)}
                </span>
                <span className="ml-auto flex gap-1.5">
                  <button type="button" className={btn} onClick={() => onGo(c.checkT)} title="Pause just after they come apart">
                    Check
                  </button>
                  <button type="button" className={btn} onClick={() => setDone((d) => new Set(d).add(key(c)))}>
                    Looks right
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}
