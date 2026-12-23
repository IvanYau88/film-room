import { clampRange } from "@/lib/clip-range";
import { hiddenSet } from "./hidden";
import { labelAt, type TrackLabel } from "./labels";
import type { TrackingDiscFlight } from "./schema";

/**
 * Throws: the tracker's disc flights, put on the YouTube clock and matched to named players. Pure, so
 * the review screen and the draft route share it and tests need no database.
 *
 * A flight's thrower and receiver are the tracker's guesses (the receiver is the track nearest where the
 * disc's path ends; the thrower is the likeliest of the `thrower_candidates` when the tracker followed the
 * disc back to the release, else the track nearest where the path starts). The coach can pick another of the
 * candidates for the thrower; the tracker's list is never applied on its own. The receiver the coach sets from
 * the roster (or marks the throw incomplete), since the tracker loses the disc in the catcher's hands and its
 * nearest box is often a defender. Only a track the coach has named becomes a player; nothing here guesses a name.
 */

export interface DiscPoint {
  /** YouTube time. */
  t: number;
  xy: [number, number];
  interp: boolean;
}

export interface ThrowEnd {
  trackId: number | null;
  /** The player the coach named for that track at that moment, if any. */
  playerId: string | null;
}

/** A track that may have thrown the disc, with the tracker's rough confidence and who the coach named it. */
export interface ThrowCandidate {
  trackId: number;
  /** Share of the likelihood among the candidates and "nobody", 0 to 1. A rough guide, not a calibrated odds. */
  p: number;
  playerId: string | null;
}

export interface Throw {
  flightId: number;
  /** YouTube time of the first and last disc point. */
  startSec: number;
  endSec: number;
  /** YouTube time the disc left the hand, when the tracker followed it back before the first point. */
  releaseSec: number | null;
  points: DiscPoint[];
  /** Who threw it: the coach's pick if there is one, else the tracker's, unless that track is hidden as not a player. */
  thrower: ThrowEnd;
  /**
   * Every track the tracker thinks may have thrown it, best first (empty for runs from before the tracker
   * ranked them). Only these can be picked.
   */
  throwerCandidates: ThrowCandidate[];
  /** The coach chose `thrower` from the candidates instead of leaving the tracker's first. */
  throwerPicked: boolean;
  /** Who caught it: the coach's pick from the roster if set (no track), else the tracker's nearest box. */
  receiver: ThrowEnd;
  /** The coach set the receiver (or marked the throw incomplete) instead of leaving the tracker's guess. */
  receiverPicked: boolean;
  /** The coach marked that nobody caught it. */
  incomplete: boolean;
  /**
   * The named thrower of the next throw, when it starts within NEXT_THROW_MAX_SEC: whoever throws next caught
   * this one (unless it was a turnover). Offered to the coach as the receiver, never applied on its own.
   */
  nextThrower: string | null;
}

/** A throw this soon after another one ends is the catcher's next throw (a pivot and a fake take a few seconds). */
export const NEXT_THROW_MAX_SEC = 8;

/**
 * Flights on the YouTube clock with the players named at each end. `picks` maps a flight id to the
 * thrower track the coach chose; a pick that is no longer one of the flight's candidates is ignored.
 * `receiverPicks` maps a flight id to the receiving player the coach set, or null for incomplete.
 */
export function resolveThrows(
  flights: TrackingDiscFlight[],
  offsetSec: number,
  labels: TrackLabel[],
  picks: Readonly<Record<string, ThrowerPick>> = {},
  hidden: readonly number[] = [],
  receiverPicks: Readonly<Record<string, string | null>> = {},
): Throw[] {
  const notPlayers = hiddenSet(hidden);
  const player = (trackId: number, fileT: number) => labelAt(labels, trackId, fileT)?.playerId ?? null;
  const receiverEnd = (flightId: number, track: number | null, endT: number) => {
    const key = String(flightId);
    if (key in receiverPicks) {
      const playerId = receiverPicks[key] ?? null;
      return { receiver: { trackId: null, playerId }, receiverPicked: true, incomplete: playerId === null };
    }
    return {
      receiver: { trackId: track, playerId: track === null ? null : player(track, endT) },
      receiverPicked: false,
      incomplete: false,
    };
  };
  return flights
    .map((f) => {
      // Who held the disc is judged at the release when the tracker found it, else where the flight starts.
      const throwT = f.release?.t ?? f.first_t;
      const candidates = (f.thrower_candidates ?? [])
        .filter((c) => !notPlayers.has(c.track_id))
        .map((c) => ({
        trackId: c.track_id,
        p: c.p,
        playerId: player(c.track_id, throwT),
      }));
      const pick = picks[String(f.flight_id)];
      const rosterPick = typeof pick === "object" ? pick.playerId : null;
      const picked = typeof pick === "number" && candidates.some((c) => c.trackId === pick);
      const trackerPick = f.thrower_track_id !== null && notPlayers.has(f.thrower_track_id) ? null : f.thrower_track_id;
      const throwerTrack = rosterPick ? null : picked ? (pick as number) : trackerPick;
      const receiverTrack = f.receiver_track_id !== null && notPlayers.has(f.receiver_track_id) ? null : f.receiver_track_id;
      return {
        flightId: f.flight_id,
        startSec: f.first_t + offsetSec,
        endSec: f.last_t + offsetSec,
        releaseSec: f.release ? f.release.t + offsetSec : null,
        points: f.points.map((p) => ({ t: p.t + offsetSec, xy: p.xy, interp: p.interp === true })),
        thrower: {
          trackId: throwerTrack,
          playerId: rosterPick ?? (throwerTrack === null ? null : player(throwerTrack, throwT)),
        },
        throwerCandidates: candidates,
        throwerPicked: picked || rosterPick !== null,
        ...receiverEnd(f.flight_id, receiverTrack, f.last_t),
        nextThrower: null as string | null,
      };
    })
    .sort((a, b) => a.startSec - b.startSec)
    .map((t, k, all) => {
      if (t.incomplete) return t;
      const next = all[k + 1];
      const nextAt = next ? (next.releaseSec ?? next.startSec) : Infinity;
      const soon = next && nextAt - t.endSec <= NEXT_THROW_MAX_SEC;
      return soon && next.thrower.playerId ? { ...t, nextThrower: next.thrower.playerId } : t;
    });
}

/** The other tracks the coach can pick as the thrower, whatever the tracker's (uncalibrated) confidence. */
export function throwerAlternatives(t: Throw): ThrowCandidate[] {
  return t.throwerCandidates.filter((c) => c.trackId !== t.thrower.trackId);
}

/**
 * The thrower the coach set for a flight: a track from its candidates, or a player from the roster when the
 * tracker never offered the real thrower.
 */
export type ThrowerPick = number | { playerId: string };

/** Context kept around a throw when it becomes a clip: the set-up before the release and the catch. */
export const THROW_LEAD_SEC = 2;
export const THROW_TAIL_SEC = 1.5;

export interface ThrowDraft {
  flightId: number;
  startSec: number;
  endSec: number;
  note: string;
  playerIds: string[];
}

/** Whether none of a throw is in the YouTube video: the tracked file can start before it or run past its end. */
function outsideVideo(t: Throw, durationSec?: number): boolean {
  return t.endSec <= 0 || (!!durationSec && t.startSec >= durationSec);
}

/**
 * The pending clip for a throw between two named players (or by a named thrower, marked incomplete), or null
 * while an end it needs has no name, or when the video does not show the throw.
 */
export function throwDraft(t: Throw, names: Map<string, string>, durationSec?: number): ThrowDraft | null {
  const from = t.thrower.playerId;
  const to = t.receiver.playerId;
  if (!from || !names.has(from) || outsideVideo(t, durationSec)) return null;
  const { start, end } = clampRange({ start: t.startSec - THROW_LEAD_SEC, end: t.endSec + THROW_TAIL_SEC }, durationSec);
  const range = { flightId: t.flightId, startSec: start, endSec: end };
  if (t.incomplete) return { ...range, note: `Throw by ${names.get(from)}, incomplete`, playerIds: [from] };
  if (!to || !names.has(to)) return null;
  return {
    ...range,
    note: from === to ? `Throw by ${names.get(from)}` : `${names.get(from)} to ${names.get(to)}`,
    playerIds: from === to ? [from] : [from, to],
  };
}

export type ThrowStatus = "drafted" | "ready" | "needs-names" | "no-players" | "outside";

/** Where a throw stands for the coach: already drafted, ready to draft, waiting on names, or not in the video. */
export function throwStatus(t: Throw, names: Map<string, string>, drafted: ReadonlySet<number>, durationSec?: number): ThrowStatus {
  if (drafted.has(t.flightId)) return "drafted";
  if (outsideVideo(t, durationSec)) return "outside";
  if (throwDraft(t, names)) return "ready";
  if (t.thrower.trackId === null && t.receiver.trackId === null && !t.receiverPicked) return "no-players";
  return "needs-names";
}

/** The disc at YouTube time t during a flight, interpolated between points, with the trail behind it. */
export function discAt(
  throws: Throw[],
  t: number,
  trailSec = 0.6,
): { xy: [number, number]; trail: Array<[number, number]>; flightId: number } | null {
  for (const th of throws) {
    if (t < th.startSec || t > th.endSec) continue;
    const pts = th.points;
    if (pts.length === 0) continue;
    let i = pts.findIndex((p) => p.t >= t);
    if (i < 0) i = pts.length - 1;
    const b = pts[i]!;
    const a = pts[Math.max(0, i - 1)]!;
    const k = b.t === a.t ? 1 : (t - a.t) / (b.t - a.t);
    const xy: [number, number] = [a.xy[0] + (b.xy[0] - a.xy[0]) * k, a.xy[1] + (b.xy[1] - a.xy[1]) * k];
    const trail = pts.filter((p) => p.t >= t - trailSec && p.t < t).map((p) => p.xy);
    return { xy, trail: [...trail, xy], flightId: th.flightId };
  }
  return null;
}
