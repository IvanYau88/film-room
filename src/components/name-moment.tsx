"use client";

import { useMemo, useState } from "react";
import { api } from "@/lib/api";
import { isOurs } from "@/lib/teams";
import type { Player } from "@/lib/types";
import { Fold } from "./fold";
import { Key, useNamingKeys } from "./use-naming-keys";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/input";

interface MomentTrack {
  trackId: number;
  startT: number;
  endT: number;
  /** The proposed name, or null when nobody looks enough like them. */
  playerId: string | null;
  sure: "likely" | "maybe" | null;
}

interface Moment {
  atSec: number | null;
  /** Unnamed tracks worth naming left on the film. */
  left: number;
  /** Players already named on someone else at this moment: not offered. */
  busy: string[];
  tracks: MomentTrack[];
}

/** A row's answer: a player, "not" (the proposal is wrong, leave it unnamed) or "later". */
type Choice = string | "not" | "later";

/**
 * "Name everyone here" (`solveMoment`): the moment with the most unnamed players, paused, with a name proposed
 * for each by jersey number and looks (every player once). The proposals show on the boxes; the coach changes any that are wrong
 * and confirms the set with one click. A changed or turned-down proposal is remembered as "Not them".
 */
export function NameMoment({
  filmId,
  roster,
  onGo,
  onPreview,
  onFocus,
  onNamed,
  getTime,
  keys = true,
}: {
  filmId: string;
  roster: Player[];
  /** Pause the video at this YouTube time. */
  onGo: (sec: number) => void;
  /** Show these names on the boxes until confirmed (null clears them). */
  onPreview: (names: ReadonlyMap<number, string> | null) => void;
  /** Highlight this track's box. */
  onFocus: (trackId: number | null) => void;
  /** Names were saved. */
  onNamed: (count: number) => void;
  /** The video's current YouTube time, for naming everyone on the frame the coach is paused on. */
  getTime?: () => number;
  /** Whether Enter and S answer this set (not while another naming question is open). */
  keys?: boolean;
}) {
  const [moment, setMoment] = useState<Moment | null>(null);
  const [choices, setChoices] = useState<Map<number, Choice>>(new Map());
  const [later, setLater] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(0);
  // Whether the last look was the coach's own frame (so "nobody here" reads right).
  const [ownFrame, setOwnFrame] = useState(false);
  const players = useMemo(() => roster.filter(isOurs).sort((a, b) => a.name.localeCompare(b.name)), [roster]);
  const nameOf = useMemo(() => new Map(roster.map((p) => [p.id, p.name])), [roster]);

  const preview = (m: Moment, c: Map<number, Choice>) => {
    const shown = new Map<number, string>();
    for (const t of m.tracks) {
      const choice = c.get(t.trackId);
      if (choice && choice !== "not" && choice !== "later") shown.set(t.trackId, choice);
    }
    onPreview(shown);
  };

  async function load(skip: number[], atSec?: number) {
    setBusy(true);
    setError(null);
    setOwnFrame(atSec !== undefined);
    try {
      const q = new URLSearchParams();
      if (skip.length) q.set("skip", skip.join(","));
      if (atSec !== undefined) q.set("at", atSec.toFixed(2));
      const m = await api<Moment>(`/api/films/${filmId}/tracking/moment${q.size ? `?${q}` : ""}`);
      const c = new Map<number, Choice>(m.tracks.map((t) => [t.trackId, t.playerId ?? "later"]));
      setMoment(m);
      setChoices(c);
      if (m.atSec !== null) {
        onGo(m.atSec);
        preview(m, c);
      } else onPreview(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not find a moment to name");
    } finally {
      setBusy(false);
    }
  }

  function choose(trackId: number, choice: Choice) {
    const c = new Map(choices).set(trackId, choice);
    setChoices(c);
    if (moment) preview(moment, c);
  }

  function stop() {
    setMoment(null);
    setChoices(new Map());
    onPreview(null);
    onFocus(null);
  }

  async function confirm() {
    if (!moment) return;
    const names: { trackId: number; playerId: string }[] = [];
    const notThem: { trackId: number; playerId: string }[] = [];
    const skipped: number[] = [];
    for (const t of moment.tracks) {
      const choice = choices.get(t.trackId) ?? "later";
      if (choice === "later") skipped.push(t.trackId);
      else if (choice !== "not") names.push({ trackId: t.trackId, playerId: choice });
      // A proposal turned down or changed is a "Not them" for the proposed player.
      if (t.playerId && choice !== t.playerId && choice !== "later") notThem.push({ trackId: t.trackId, playerId: t.playerId });
      if (choice === "not") skipped.push(t.trackId);
    }
    setBusy(true);
    setError(null);
    try {
      if (names.length || notThem.length) {
        await api(`/api/films/${filmId}/tracking/moment`, { method: "POST", body: { names, notThem } });
      }
      setDone((d) => d + names.length);
      onNamed(names.length);
      const nextLater = [...later, ...skipped];
      setLater(nextLater);
      onFocus(null);
      await load(nextLater);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the names");
      setBusy(false);
    }
  }

  // A player chosen on two rows would be in two places at once.
  const twice = new Set<string>();
  const seen = new Set<string>();
  for (const c of choices.values()) {
    if (c === "not" || c === "later") continue;
    if (seen.has(c)) twice.add(c);
    seen.add(c);
  }

  function skipMoment() {
    if (!moment) return;
    const nextLater = [...later, ...moment.tracks.map((t) => t.trackId)];
    setLater(nextLater);
    void load(nextLater);
  }

  const open = moment !== null && moment.atSec !== null;
  useNamingKeys(
    keys && open && !busy ? { skip: skipMoment, ...(twice.size === 0 ? { yes: () => void confirm() } : {}) } : null,
  );

  return (
    <Fold
      id="name-everyone"
      label="Name everyone here"
      className="text-sm"
      title={<h3 className="font-semibold text-foreground">Name everyone here</h3>}
      actions={done > 0 && <span className="text-xs text-muted-foreground">{done} named this sitting</span>}
    >
      {!moment && (
        <div className="mt-2 space-y-2">
          <p className="text-xs text-muted-foreground">
            Pauses where the most players are unnamed and proposes a name for each by their jersey number and how they look, every player once.
            Fix any that are wrong, then confirm them all with one click.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={busy} onClick={() => void load(later)}>
              Name everyone here
            </Button>
            {getTime && (
              <Button variant="outline"
                type="button"
               
                disabled={busy}
                onClick={() => void load(later, getTime())}
                title="Use the frame you are paused on: a roll call, a lineup or a huddle where everyone is easy to tell apart"
              >
                On this frame
              </Button>
            )}
          </div>
        </div>
      )}
      {moment && moment.atSec === null && (
        <div className="mt-2 space-y-2">
          {ownFrame ? (
            <p className="text-muted-foreground">Nobody unnamed on this frame. Pause where people are on screen, or let it pick the busiest moment.</p>
          ) : (
            <p className="text-positive">Nobody left to name here{later.length ? " (apart from the ones you left for later)" : ""}.</p>
          )}
          <Button variant="outline" type="button" onClick={stop}>
            Close
          </Button>
        </div>
      )}
      {moment && moment.atSec !== null && (
        <div className="mt-2 space-y-2">
          <p className="text-xs text-muted-foreground">
            {moment.tracks.length} unnamed {moment.tracks.length === 1 ? "person" : "people"} on screen; {moment.left} unnamed
            tracks left on the film. Names in grey are a maybe: check those boxes first.
          </p>
          <ul className="space-y-1.5">
            {moment.tracks.map((t, k) => {
              const choice = choices.get(t.trackId) ?? "later";
              const clash = choice !== "not" && choice !== "later" && twice.has(choice);
              return (
                <li key={t.trackId} className="flex items-center gap-2" onMouseEnter={() => onFocus(t.trackId)} onMouseLeave={() => onFocus(null)}>
                  <button
                    type="button"
                    className="tnum w-6 shrink-0 text-right text-muted-foreground underline"
                    title="Show this person"
                    onClick={() => onFocus(t.trackId)}
                  >
                    {k + 1}
                  </button>
                  <NativeSelect
                    className={`min-w-0 flex-1 ${t.sure === "maybe" && choice === t.playerId ? "text-muted-foreground" : ""} ${clash ? "border-negative" : ""}`}
                    value={choice}
                    aria-label={`Person ${k + 1}`}
                    onFocus={() => onFocus(t.trackId)}
                    onChange={(e) => choose(t.trackId, e.target.value)}
                  >
                    {t.playerId && (
                      <option value={t.playerId}>
                        {nameOf.get(t.playerId) ?? "Proposed"} ({t.sure === "likely" ? "likely" : "maybe"})
                      </option>
                    )}
                    <option value="later">Leave for later</option>
                    {t.playerId && <option value="not">Not {nameOf.get(t.playerId) ?? "them"}, leave unnamed</option>}
                    <optgroup label="Someone else">
                      {players
                        .filter((p) => p.id !== t.playerId && !moment.busy.includes(p.id))
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                    </optgroup>
                  </NativeSelect>
                </li>
              );
            })}
          </ul>
          {twice.size > 0 && (
            <p className="text-xs text-negative" role="alert">
              {[...twice].map((p) => nameOf.get(p)).join(", ")} chosen twice: a player is in one place at a time.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={busy || twice.size > 0} onClick={() => void confirm()}>
              Confirm all
            </Button>
            <Button variant="outline"
              type="button"
             
              disabled={busy}
              onClick={skipMoment}
            >
              Skip this moment
            </Button>
            <Button variant="outline" type="button" onClick={stop}>
              Stop
            </Button>
          </div>
          {keys && (
            <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground" aria-label="Keys">
              <span className="whitespace-nowrap">
                <Key>Enter</Key> confirm all
              </span>
              <span className="whitespace-nowrap">
                <Key>S</Key> skip this moment
              </span>
            </p>
          )}
        </div>
      )}
      {error && (
        <p className="mt-2 text-negative" role="alert">
          {error}
        </p>
      )}
    </Fold>
  );
}
