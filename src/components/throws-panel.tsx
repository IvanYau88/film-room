"use client";

import { formatTime } from "@/lib/clip-range";
import type { Player } from "@/lib/types";
import { throwerAlternatives, throwStatus, type Throw, type ThrowCandidate, type ThrowStatus } from "@/tracking/throws";
import { Fold, ResizableList } from "./fold";
import type { LogThrowMatch } from "./stat-log-panel";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/input";

interface Props {
  throws: Throw[];
  drafted: number[];
  roster: Player[];
  busy: boolean;
  /** Pause on the release, to see (and for an admin, name) who threw and caught it. */
  onGo: (t: Throw) => void;
  onPlay: (t: Throw) => void;
  onDraft: () => void;
  /** Use another of the tracker's candidates, or a roster player, as the thrower; null goes back to the tracker's. */
  onPickThrower: (t: Throw, pick: number | { playerId: string } | null) => void;
  /** Set who caught it from the roster, "incomplete", or null to go back to the tracker's guess. */
  onPickReceiver: (t: Throw, receiver: { playerId: string } | "incomplete" | null) => void;
  /**
   * An admin, who gets the film ready: names players on the video and corrects who threw and caught each
   * throw. A coach reads the throws and drafts their clips.
   */
  canNameBoxes: boolean;
  /** Throws the film's stat log matched (`StatLogPanel`), by flight id: offered, never applied. */
  fromLog?: ReadonlyMap<number, LogThrowMatch>;
  onUseLog?: (t: Throw, m: LogThrowMatch) => void;
}

const STATUS_TEXT: Record<ThrowStatus, string> = {
  drafted: "Drafted",
  ready: "Ready to draft",
  "needs-names": "Players not named yet",
  "no-players": "No players near the disc",
};

/** The disc flights the tracker found, and one button to draft clips for those between named players. */
export function ThrowsPanel({ throws, drafted, roster, busy, onGo, onPlay, onDraft, onPickThrower, onPickReceiver, canNameBoxes, fromLog, onUseLog }: Props) {
  const names = new Map(roster.map((p) => [p.id, p.name]));
  const done = new Set(drafted);
  const statuses = throws.map((t) => throwStatus(t, names, done));
  const ready = statuses.filter((s) => s === "ready").length;
  // A track number means something only to whoever can name that box on the video.
  const unnamed = (trackId: number) => (canNameBoxes ? `track ${trackId}` : "unnamed player");
  const end = (e: Throw["thrower"]) => (e.playerId ? (names.get(e.playerId) ?? "Unknown") : e.trackId ? unnamed(e.trackId) : "?");
  const candidate = (c: ThrowCandidate) => (c.playerId ? (names.get(c.playerId) ?? "Unknown") : unnamed(c.trackId));

  return (
    <Fold
      id="throws"
      label="Throws"
      title={
        <h2 className="text-base font-semibold">
          Throws <span className="font-normal text-muted-foreground">({throws.length})</span>
        </h2>
      }
      actions={
        <Button type="button" disabled={busy || ready === 0} onClick={onDraft}>
          {ready === 0 ? "No throws to draft" : `Draft ${ready} clip${ready === 1 ? "" : "s"}`}
        </Button>
      }
    >
      <p className="mt-1 text-xs text-muted-foreground">
        Found from the disc&apos;s motion, so some are missed and a few are not throws. A clip is drafted only when both
        players are named.
        {canNameBoxes &&
          " Open a throw and click a box to name someone. The tracker's best guess at the thrower comes first, with the other likely throwers offered next to it: pick one if it is them. The receiver is often wrong (the tracker loses the disc in the catch), so set it from the list when it is."}
      </p>
      <div className="mt-2">
        <ResizableList id="throws" label="throws">
          <ul className="divide-y divide-border text-sm">
            {throws.map((t, i) => {
              const status = statuses[i]!;
              // Picking an unnamed candidate helps only someone who can then name it.
              const alternatives = status === "drafted" || !canNameBoxes ? [] : throwerAlternatives(t);
              return (
                <li key={t.flightId} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                  <button type="button" className="tnum font-mono text-primary underline" onClick={() => onPlay(t)} title="Play this throw">
                    {formatTime(t.startSec)}
                  </button>
                  <span className="min-w-0 flex-1">
                    <span className={t.thrower.playerId ? "font-medium" : "text-muted-foreground"}>{end(t.thrower)}</span>
                    <span aria-hidden> → </span>
                    <span className="sr-only"> to </span>
                    <span className={t.receiver.playerId ? "font-medium" : "text-muted-foreground"}>
                      {t.incomplete ? "incomplete" : end(t.receiver)}
                    </span>
                  </span>
                  <span className={`text-xs ${status === "ready" ? "text-primary" : "text-muted-foreground"}`}>{status === "needs-names" && canNameBoxes ? "Name the players" : STATUS_TEXT[status]}</span>
                  {status === "needs-names" && (
                    <Button variant="outline" type="button" className="min-h-9" onClick={() => onGo(t)}>
                      {canNameBoxes ? "Name" : "Show"}
                    </Button>
                  )}
                  {status !== "drafted" && canNameBoxes && (
                    <label className="flex items-center gap-1 text-xs text-muted-foreground">
                      <span>Thrown by</span>
                      <NativeSelect
                        className="w-auto px-2"
                        disabled={busy}
                        // A roster pick has no track; a candidate pick shows under "Or was it".
                        value={t.throwerPicked && t.thrower.trackId === null ? (t.thrower.playerId ?? "") : ""}
                        onChange={(e) => onPickThrower(t, e.target.value === "" ? null : { playerId: e.target.value })}
                      >
                        <option value="">Tracker&apos;s pick</option>
                        {roster.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </NativeSelect>
                    </label>
                  )}
                  {status !== "drafted" && canNameBoxes && (
                    <label className="flex items-center gap-1 text-xs text-muted-foreground">
                      <span>Caught by</span>
                      <NativeSelect
                        className="w-auto px-2"
                        disabled={busy}
                        value={t.incomplete ? "incomplete" : t.receiverPicked ? (t.receiver.playerId ?? "") : ""}
                        onChange={(e) => {
                          const v = e.target.value;
                          onPickReceiver(t, v === "" ? null : v === "incomplete" ? "incomplete" : { playerId: v });
                        }}
                      >
                        <option value="">Tracker&apos;s guess</option>
                        <option value="incomplete">Nobody (incomplete)</option>
                        {roster.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </NativeSelect>
                    </label>
                  )}
                  {status !== "drafted" &&
                    canNameBoxes &&
                    t.nextThrower &&
                    !t.receiverPicked &&
                    t.receiver.playerId !== t.nextThrower &&
                    names.has(t.nextThrower) && (
                      <span className="flex basis-full items-center gap-2 text-xs text-muted-foreground">
                        {names.get(t.nextThrower)} threw next, so probably caught it.
                        <Button variant="outline"
                          type="button"
                          className="min-h-9 px-2.5"
                          disabled={busy}
                          onClick={() => onPickReceiver(t, { playerId: t.nextThrower! })}
                          title={`Set ${names.get(t.nextThrower)} as the receiver`}
                        >
                          {names.get(t.nextThrower)}?
                        </Button>
                      </span>
                    )}
                  {status !== "drafted" &&
                    canNameBoxes &&
                    onUseLog &&
                    (() => {
                      const m = fromLog?.get(t.flightId);
                      if (!m?.passerId) return null;
                      const receiver = m.caught ? m.receiverId : null;
                      const agrees = t.thrower.playerId === m.passerId && (m.caught ? t.receiver.playerId === receiver && !t.incomplete : t.incomplete);
                      if (agrees) return null;
                      const nameBox = t.thrower.trackId !== null && !t.thrower.playerId && !t.throwerCandidates.some((c) => c.playerId === m.passerId);
                      const to = m.caught ? (receiver ? names.get(receiver) : "someone not matched") : m.action === "Drop" ? `${m.receiverId ? names.get(m.receiverId) : "someone"}, dropped` : "a throwaway";
                      return (
                        <span className="flex basis-full flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          Stat log: {names.get(m.passerId)} to {to}
                          {nameBox && ` (names track ${t.thrower.trackId} ${names.get(m.passerId)})`}.
                          <Button variant="outline" type="button" className="min-h-9 px-2.5" disabled={busy} onClick={() => onUseLog(t, m)}>
                            Use the log
                          </Button>
                        </span>
                      );
                    })()}
                  {alternatives.length > 0 && (
                    <span className="flex basis-full flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                      {t.throwerPicked ? "You picked the thrower. The tracker also considered" : "Or was it"}
                      {alternatives.map((c) => (
                        <Button variant="outline"
                          key={c.trackId}
                          type="button"
                          className="min-h-9 px-2.5"
                          disabled={busy}
                          onClick={() => onPickThrower(t, c.trackId)}
                          title={`Use ${candidate(c)} as the thrower (${Math.round(c.p * 100)}% likely)`}
                        >
                          {candidate(c)}?
                        </Button>
                      ))}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </ResizableList>
      </div>
    </Fold>
  );
}
