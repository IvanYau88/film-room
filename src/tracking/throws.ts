import { labelAt, type TrackLabel } from "./labels";
import type { TrackingDiscFlight } from "./schema";

/**
 * Throws: the tracker's disc flights, put on the YouTube clock and matched to named players. Pure, so
 * the review screen and the draft route share it and tests need no database.
 *
 * A flight's thrower and receiver are the tracker's guesses (the track nearest where the disc's path
 * starts and ends). Only a track the coach has named becomes a player; nothing here guesses a name.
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

export interface Throw {
  flightId: number;
  /** YouTube time of the first and last disc point. */
  startSec: number;
  endSec: number;
  points: DiscPoint[];
  thrower: ThrowEnd;
  receiver: ThrowEnd;
}

export function resolveThrows(flights: TrackingDiscFlight[], offsetSec: number, labels: TrackLabel[]): Throw[] {
  const end = (trackId: number | null, fileT: number): ThrowEnd => ({
    trackId,
    playerId: trackId === null ? null : (labelAt(labels, trackId, fileT)?.playerId ?? null),
  });
  return flights
    .map((f) => ({
      flightId: f.flight_id,
      startSec: f.first_t + offsetSec,
      endSec: f.last_t + offsetSec,
      points: f.points.map((p) => ({ t: p.t + offsetSec, xy: p.xy, interp: p.interp === true })),
      thrower: end(f.thrower_track_id, f.first_t),
      receiver: end(f.receiver_track_id, f.last_t),
    }))
    .sort((a, b) => a.startSec - b.startSec);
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
