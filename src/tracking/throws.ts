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
 * candidates for the thrower; the tracker's list is never applied on its own. Only a track the coach has
 * named becomes a player; nothing here guesses a name.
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
  /** Who threw it: the coach's pick if there is one, else the tracker's first candidate. */
  thrower: ThrowEnd;
  /**
   * Every track the tracker thinks may have thrown it, best first (empty for runs from before the tracker
   * ranked them). Only these can be picked.
   */
  throwerCandidates: ThrowCandidate[];
  /** The coach chose `thrower` from the candidates instead of leaving the tracker's first. */
  throwerPicked: boolean;
  receiver: ThrowEnd;
}

/**
 * Flights on the YouTube clock with the players named at each end. `picks` maps a flight id to the
 * thrower track the coach chose; a pick that is no longer one of the flight's candidates is ignored.
 */
export function resolveThrows(
  flights: TrackingDiscFlight[],
  offsetSec: number,
  labels: TrackLabel[],
  picks: Readonly<Record<string, number>> = {},
  hidden: readonly number[] = [],
): Throw[] {
  const notPlayers = hiddenSet(hidden);
  const player = (trackId: number, fileT: number) => labelAt(labels, trackId, fileT)?.playerId ?? null;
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
      const picked = pick !== undefined && candidates.some((c) => c.trackId === pick);
      // A thrower the coach hid as "not a player" gives way to the next candidate, never to a guess.
      const trackerPick = f.thrower_track_id !== null && notPlayers.has(f.thrower_track_id) ? null : f.thrower_track_id;
      const throwerTrack = picked ? pick! : (trackerPick ?? candidates[0]?.trackId ?? null);
      const receiverTrack = f.receiver_track_id !== null && notPlayers.has(f.receiver_track_id) ? null : f.receiver_track_id;
      return {
        flightId: f.flight_id,
        startSec: f.first_t + offsetSec,
        endSec: f.last_t + offsetSec,
        releaseSec: f.release ? f.release.t + offsetSec : null,
        points: f.points.map((p) => ({ t: p.t + offsetSec, xy: p.xy, interp: p.interp === true })),
        thrower: {
          trackId: throwerTrack,
          playerId: throwerTrack === null ? null : player(throwerTrack, throwT),
        },
        throwerCandidates: candidates,
        throwerPicked: picked,
        receiver: {
          trackId: receiverTrack,
          playerId: receiverTrack === null ? null : player(receiverTrack, f.last_t),
        },
      };
    })
    .sort((a, b) => a.startSec - b.startSec);
}

/** The other tracks the coach can pick as the thrower, whatever the tracker's (uncalibrated) confidence. */
export function throwerAlternatives(t: Throw): ThrowCandidate[] {
  if (t.throwerCandidates.length < 2) return [];
  return t.throwerCandidates.filter((c) => c.trackId !== t.thrower.trackId);
}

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

/** The pending clip for a throw between two named players, or null while either end has no name. */
export function throwDraft(t: Throw, names: Map<string, string>, durationSec?: number): ThrowDraft | null {
  const from = t.thrower.playerId;
  const to = t.receiver.playerId;
  if (!from || !to || !names.has(from) || !names.has(to)) return null;
  const end = t.endSec + THROW_TAIL_SEC;
  return {
    flightId: t.flightId,
    startSec: Math.max(0, t.startSec - THROW_LEAD_SEC),
    endSec: durationSec ? Math.min(durationSec, end) : end,
    note: from === to ? `Throw by ${names.get(from)}` : `${names.get(from)} to ${names.get(to)}`,
    playerIds: from === to ? [from] : [from, to],
  };
}

export type ThrowStatus = "drafted" | "ready" | "needs-names" | "no-players";

/** Where a throw stands for the coach: already drafted, ready to draft, or waiting on names. */
export function throwStatus(t: Throw, names: Map<string, string>, drafted: ReadonlySet<number>): ThrowStatus {
  if (drafted.has(t.flightId)) return "drafted";
  if (throwDraft(t, names)) return "ready";
  if (t.thrower.trackId === null && t.receiver.trackId === null) return "no-players";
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
