"use client";

import { formatTime } from "@/lib/clip-range";
import type { Player } from "@/lib/types";
import { throwerAlternatives, throwStatus, type Throw, type ThrowCandidate, type ThrowStatus } from "@/tracking/throws";
import { btn, btnPrimary } from "./ui";

interface Props {
  throws: Throw[];
  drafted: number[];
  roster: Player[];
  busy: boolean;
  /** Pause on the release so the coach can name the players (or watch the throw). */
  onGo: (t: Throw) => void;
  onPlay: (t: Throw) => void;
  onDraft: () => void;
  /** Use another of the tracker's candidates as the thrower. */
  onPickThrower: (t: Throw, trackId: number) => void;
}

const STATUS_TEXT: Record<ThrowStatus, string> = {
  drafted: "Drafted",
  ready: "Ready to draft",
  "needs-names": "Name the players",
  "no-players": "No players near the disc",
};

/** The disc flights the tracker found, and one button to draft clips for those between named players. */
export function ThrowsPanel({ throws, drafted, roster, busy, onGo, onPlay, onDraft, onPickThrower }: Props) {
  const names = new Map(roster.map((p) => [p.id, p.name]));
  const done = new Set(drafted);
  const statuses = throws.map((t) => throwStatus(t, names, done));
  const ready = statuses.filter((s) => s === "ready").length;
  const end = (e: Throw["thrower"]) => (e.playerId ? (names.get(e.playerId) ?? "Unknown") : e.trackId ? `track ${e.trackId}` : "?");
  const candidate = (c: ThrowCandidate) => (c.playerId ? (names.get(c.playerId) ?? "Unknown") : `track ${c.trackId}`);

  return (
    <section aria-label="Throws" className="rounded-xl border border-line bg-surface p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold">
          Throws <span className="font-normal text-soft">({throws.length})</span>
        </h2>
        <button type="button" className={btnPrimary} disabled={busy || ready === 0} onClick={onDraft}>
          {ready === 0 ? "No throws to draft" : `Draft ${ready} clip${ready === 1 ? "" : "s"}`}
        </button>
      </div>
      <p className="mt-1 text-xs text-soft">
        Found from the disc&apos;s motion, so some are missed and a few are not throws. A clip is drafted only when both
        players are named; open a throw and click a box to name someone. The tracker&apos;s best guess at the thrower comes
        first, with the other likely throwers offered next to it: pick one if it is them.
      </p>
      <ul className="mt-2 max-h-72 divide-y divide-line overflow-y-auto text-sm">
        {throws.map((t, i) => {
          const status = statuses[i]!;
          const alternatives = status === "drafted" ? [] : throwerAlternatives(t);
          return (
            <li key={t.flightId} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
              <button type="button" className="tnum font-mono text-turf underline" onClick={() => onPlay(t)} title="Play this throw">
                {formatTime(t.startSec)}
              </button>
              <span className="min-w-0 flex-1">
                <span className={t.thrower.playerId ? "font-medium" : "text-soft"}>{end(t.thrower)}</span>
                <span aria-hidden> → </span>
                <span className="sr-only"> to </span>
                <span className={t.receiver.playerId ? "font-medium" : "text-soft"}>{end(t.receiver)}</span>
              </span>
              <span className={`text-xs ${status === "ready" ? "text-turf" : "text-soft"}`}>{STATUS_TEXT[status]}</span>
              {status === "needs-names" && (
                <button type="button" className={`${btn} min-h-9`} onClick={() => onGo(t)}>
                  Name
                </button>
              )}
              {alternatives.length > 0 && (
                <span className="flex basis-full flex-wrap items-center gap-x-2 gap-y-1 text-xs text-soft">
                  {t.throwerPicked ? "You picked the thrower. The tracker also considered" : "Or was it"}
                  {alternatives.map((c) => (
                    <button
                      key={c.trackId}
                      type="button"
                      className={`${btn} min-h-9 px-2.5`}
                      disabled={busy}
                      onClick={() => onPickThrower(t, c.trackId)}
                      title={`Use ${candidate(c)} as the thrower (${Math.round(c.p * 100)}% likely)`}
                    >
                      {candidate(c)}?
                    </button>
                  ))}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
