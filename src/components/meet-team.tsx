"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { formatTime } from "@/lib/clip-range";
import type { Player } from "@/lib/types";
import { Fold } from "./fold";
import { Button } from "@/components/ui/button";
import { Input, NativeSelect } from "@/components/ui/input";

interface GroupTrack {
  trackId: number;
  firstT: number;
  lastT: number;
}

interface Props {
  filmId: string;
  /** The players who can be named on this film. */
  roster: Player[];
  /** Show this moment of the film with the track picked out (YouTube seconds). */
  onShow: (trackId: number, atSec: number) => void;
  onNamed: () => void;
}

/**
 * "Meet the team" (README "Meet the team", `src/tracking/meet.ts`): before naming point by point, the film's
 * looks in about as many groups as players came, one group at a time. The coach picks who most of a group is,
 * unticks anyone who is not them, and names the rest at once; nothing is named without that click.
 */
export function MeetTeam({ filmId, roster, onShow, onNamed }: Props) {
  const [count, setCount] = useState(String(roster.length));
  const [loaded, setLoaded] = useState<{ runId: string; groups: GroupTrack[][] } | null>(null);
  const [at, setAt] = useState(0);
  const [player, setPlayer] = useState("");
  const [off, setOff] = useState<Set<number>>(new Set());
  const [named, setNamed] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const act = async (f: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await f();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  const next = () => {
    setAt((k) => k + 1);
    setPlayer("");
    setOff(new Set());
  };

  const start = () =>
    act(async () => {
      const res = await api<{ runId: string; groups: GroupTrack[][] }>(`/api/films/${filmId}/tracking/meet?groups=${Number(count)}`);
      setLoaded(res);
      setAt(0);
      setNamed(0);
      setPlayer("");
      setOff(new Set());
    });

  const group = loaded?.groups[at] ?? null;
  const accept = group?.filter((t) => !off.has(t.trackId)) ?? [];

  const save = () =>
    act(async () => {
      if (!group || !player) return;
      await api(`/api/films/${filmId}/tracking/meet`, {
        body: { playerId: player, accept: accept.map((t) => t.trackId), reject: group.filter((t) => off.has(t.trackId)).map((t) => t.trackId) },
      });
      setNamed((n) => n + accept.length);
      onNamed();
      next();
    });

  const valid = Number.isInteger(Number(count)) && Number(count) >= 1 && Number(count) <= 60;
  return (
    <Fold
      id="meet-team"
      label="Meet the team"
      title={
        <h2 className="text-base font-semibold">
          Meet the team{" "}
          {loaded && loaded.groups.length > 0 && (
            <span className="font-normal text-muted-foreground">
              (group {Math.min(at + 1, loaded.groups.length)} of {loaded.groups.length}, {named} named)
            </span>
          )}
        </h2>
      }
    >
      <p className="mt-1 text-xs text-muted-foreground">
        Start here on a new film. Its people are put in groups that look alike, about one per player. Name each group
        for whoever most of it is and untick anyone who is not them. Everyone then has a few names to go on, and the
        names offered later are wrong less often.
      </p>
      {error && (
        <p className="mt-1 text-sm text-negative" role="alert">
          {error}
        </p>
      )}
      {!loaded || at >= loaded.groups.length ? (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
          {loaded && (
            <span className="basis-full text-muted-foreground">
              {loaded.groups.length === 0
                ? "Nothing to group: every track of 10 seconds or more is named, hidden or off the field."
                : `Every group answered. ${named} tracks named.`}
            </span>
          )}
          <label className="flex items-center gap-2">
            <span>Players here</span>
            <Input className="w-20" type="number" min={1} max={60} value={count} onChange={(e) => setCount(e.target.value)} />
          </label>
          <Button type="button" disabled={busy || !valid} onClick={() => void start()}>
            {loaded ? "Group again" : "Show the groups"}
          </Button>
        </div>
      ) : (
        group && (
          <div className="mt-2 space-y-2" role="group" aria-label="Group">
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-2">
              {group.map((t) => {
                const out = off.has(t.trackId);
                return (
                  <li key={t.trackId} className={`rounded-lg border p-1 ${out ? "border-border opacity-50" : "border-primary"}`}>
                    <button
                      type="button"
                      className="flex h-16 w-full items-center justify-center overflow-hidden rounded-md bg-black/80"
                      title="Show this moment"
                      onClick={() => onShow(t.trackId, Math.min(t.firstT + 0.5, t.lastT))}
                    >
                      <Thumb src={`/api/films/${filmId}/tracking/thumbs/${t.trackId}?run=${loaded.runId}`} alt={`Track ${t.trackId}`} />
                    </button>
                    <label className="mt-1 flex items-center gap-1.5 text-xs">
                      <input
                        type="checkbox"
                        checked={!out}
                        aria-label={`Track ${t.trackId} is them`}
                        onChange={() => setOff((s) => (s.has(t.trackId) ? new Set([...s].filter((x) => x !== t.trackId)) : new Set(s).add(t.trackId)))}
                      />
                      <span className="tnum">{formatTime(t.firstT)}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
            <div className="flex flex-wrap items-center gap-2">
              <NativeSelect className="w-auto min-w-40" aria-label="Who most of them are" value={player} onChange={(e) => setPlayer(e.target.value)}>
                <option value="">Who are they?</option>
                {roster.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </NativeSelect>
              <Button type="button" disabled={busy || !player || accept.length === 0} onClick={() => void save()}>
                Name {accept.length}
              </Button>
              <Button variant="outline" type="button" disabled={busy} onClick={next}>
                Skip this group
              </Button>
            </div>
          </div>
        )
      )}
    </Fold>
  );
}

/** A track's picture strip, or a word when the tracker sent none. */
function Thumb({ src, alt }: { src: string; alt: string }) {
  const [missing, setMissing] = useState(false);
  if (missing) return <span className="text-xs text-white/70">No picture</span>;
  // eslint-disable-next-line @next/next/no-img-element -- a tiny JPEG from our own API; next/image would only re-encode it
  return <img src={src} alt={alt} width={144} height={64} className="block h-full w-full object-contain" loading="lazy" onError={() => setMissing(true)} />;
}
