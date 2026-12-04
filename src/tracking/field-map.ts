/**
 * The field map: a bird's-eye diagram of where everyone is, drawn beside the video. Built from the same
 * field mapping, team colours and in-play rule as the field numbers (`field-metrics.ts`), so it is an
 * estimate like them: it shows what the mapping puts where, not a survey.
 *
 * The server sends a window of mapped positions in field metres (`buildFieldMap`), the page draws them at
 * the playing time (`playersAt`, `markPairs`, `discOnMap`).
 */
import { apply, feet, type FieldSpec, type FrameMapping, type Vec2 } from "./field";
import type { Team } from "./field-metrics";
import { MATCHUP_MAX_M } from "./matchups";
import type { TrackingFrame } from "./schema";

/** Positions are sent at most this often: smooth enough to draw, small enough to send 30 s at once. */
export const MAP_HZ = 10;
/** Two position frames further apart than this are not blended: the player is drawn where last seen. */
const BLEND_MAX_SEC = 1;
/** A position frame further than this from the playing time is too old to draw. */
const STALE_SEC = 0.6;
/** Points of the disc's trail, seconds behind it. */
export const TRAIL_SEC = 1;
/** After a catch the disc is drawn on the receiver until the next throw, at most this long. */
const HELD_MAX_SEC = 10;

export interface MapPlayer {
  trackId: number;
  team: Team | null;
  /** The player the coach named this track as at this moment, if any. */
  playerId: string | null;
  at: Vec2;
}

export interface MapFrame {
  /** YouTube time. */
  t: number;
  players: MapPlayer[];
}

export interface MapDiscPoint {
  /** YouTube time. */
  t: number;
  at: Vec2;
}

export interface MapFlight {
  flightId: number;
  points: MapDiscPoint[];
  /** The track nearest where the flight ended, the tracker's guess at the receiver. */
  receiverTrackId: number | null;
}

export interface FieldMapWindow {
  field: FieldSpec;
  frames: MapFrame[];
  flights: MapFlight[];
}

export interface MapInput {
  frames: readonly TrackingFrame[];
  mappings: readonly (FrameMapping | null)[];
  field: FieldSpec;
  teams: ReadonlyMap<number, Team | null>;
  nameAt: (trackId: number, fileT: number) => string | null;
  /** Who is in play in each frame (null: not judged, everyone on the field counts). */
  inPlay?: readonly (Set<number> | null)[];
  hidden?: ReadonlySet<number>;
  /** Disc flights of the run, file time and normalized picture points. */
  flights?: readonly {
    flight_id: number;
    first_t: number;
    last_t: number;
    points: readonly { t: number; xy: readonly [number, number] }[];
    receiver_track_id: number | null;
  }[];
  /** Seconds to add to file time for YouTube time. */
  offsetSec: number;
}

/** How far off the field a mapped point may be and still be drawn (sideline steps, a layout out of bounds). */
const MARGIN_M = 3;

function onMap(field: FieldSpec, [x, y]: Vec2): boolean {
  return x >= -MARGIN_M && x <= field.length + MARGIN_M && y >= -MARGIN_M && y <= field.width + MARGIN_M;
}

/** The mapped frame nearest file time t, within half a second; -1 when none is. */
function nearestMapped(frames: readonly TrackingFrame[], mappings: readonly (FrameMapping | null)[], t: number): number {
  let best = -1;
  for (const [k, f] of frames.entries()) {
    if (!mappings[k]) continue;
    if (best < 0 || Math.abs(f.t - t) < Math.abs(frames[best]!.t - t)) best = k;
  }
  return best >= 0 && Math.abs(frames[best]!.t - t) <= 0.5 ? best : -1;
}

/** Positions in field metres of everyone in play, at most MAP_HZ a second, and the disc flights in the window. */
export function buildFieldMap({ frames, mappings, field, teams, nameAt, inPlay, hidden, flights = [], offsetSec }: MapInput): FieldMapWindow {
  const out: MapFrame[] = [];
  let next = -Infinity;
  for (const [k, frame] of frames.entries()) {
    const m = mappings[k];
    if (!m || frame.t < next) continue;
    next = frame.t + 1 / MAP_HZ;
    const playing = inPlay?.[k] ?? null;
    const players: MapPlayer[] = [];
    for (const det of frame.dets) {
      if (hidden?.has(det.track_id) || (playing && !playing.has(det.track_id))) continue;
      const at = apply(m.homography, feet(det.box));
      if (!at || !onMap(field, at)) continue;
      players.push({ trackId: det.track_id, team: teams.get(det.track_id) ?? null, playerId: nameAt(det.track_id, frame.t), at: round(at) });
    }
    out.push({ t: round1(frame.t + offsetSec), players });
  }
  const from = frames[0]?.t ?? Infinity;
  const to = frames.at(-1)?.t ?? -Infinity;
  const mapFlights: MapFlight[] = [];
  for (const f of flights) {
    if (f.last_t < from || f.first_t > to) continue;
    const points: MapDiscPoint[] = [];
    for (const p of f.points) {
      const k = nearestMapped(frames, mappings, p.t);
      // The disc is in the air, so where it projects onto the ground is a little off; near enough to draw.
      const at = k >= 0 ? apply(mappings[k]!.homography, [p.xy[0], p.xy[1]]) : null;
      if (at && onMap(field, at)) points.push({ t: round1(p.t + offsetSec), at: round(at) });
    }
    if (points.length >= 2) mapFlights.push({ flightId: f.flight_id, points, receiverTrackId: f.receiver_track_id });
  }
  return { field, frames: out, flights: mapFlights };
}

function round([x, y]: Vec2): Vec2 {
  return [Math.round(x * 100) / 100, Math.round(y * 100) / 100];
}

function round1(t: number): number {
  return Math.round(t * 1000) / 1000;
}

/**
 * Everyone at YouTube time t: each player blended between the position frames either side of t, so the dots
 * glide instead of stepping. A player in only one of the two frames is drawn where that frame has them.
 */
export function playersAt(frames: readonly MapFrame[], t: number): MapPlayer[] {
  if (!frames.length) return [];
  let hi = frames.findIndex((f) => f.t >= t);
  if (hi < 0) hi = frames.length - 1;
  const b = frames[hi]!;
  const a = frames[Math.max(0, hi - 1)]!;
  if (b.t < t || a.t > t || b.t - a.t > BLEND_MAX_SEC || a === b) {
    const near = Math.abs(a.t - t) <= Math.abs(b.t - t) ? a : b;
    return Math.abs(near.t - t) <= STALE_SEC ? near.players : [];
  }
  const k = (t - a.t) / (b.t - a.t);
  const before = new Map(a.players.map((p) => [p.trackId, p]));
  const after = new Map(b.players.map((p) => [p.trackId, p]));
  const out: MapPlayer[] = [];
  for (const p of k < 0.5 ? a.players : b.players) {
    const from = before.get(p.trackId);
    const to = after.get(p.trackId);
    if (from && to) out.push({ ...to, at: [from.at[0] + (to.at[0] - from.at[0]) * k, from.at[1] + (to.at[1] - from.at[1]) * k] });
    else out.push(p);
  }
  return out;
}

/**
 * Who is marking whom: each player's nearest opponent within MATCHUP_MAX_M, as the matchup numbers count it
 * (`matchups.ts`). A pair is listed once, our team's player first when teams are known.
 */
export function markPairs(players: readonly MapPlayer[], maxM = MATCHUP_MAX_M): [MapPlayer, MapPlayer][] {
  const known = players.filter((p) => p.team !== null);
  const seen = new Set<string>();
  const pairs: [MapPlayer, MapPlayer][] = [];
  for (const p of known) {
    let best: MapPlayer | null = null;
    let bestD = Infinity;
    for (const q of known) {
      if (q.team === p.team) continue;
      const d = Math.hypot(p.at[0] - q.at[0], p.at[1] - q.at[1]);
      if (d < bestD) {
        bestD = d;
        best = q;
      }
    }
    if (!best || bestD > maxM) continue;
    const [x, y] = p.team === "A" ? [p, best] : [best, p];
    const key = `${x.trackId}:${y.trackId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push([x, y]);
  }
  return pairs;
}

/**
 * The disc at YouTube time t: in the air, blended between its points with a trail of the last TRAIL_SEC;
 * after a catch, on the receiver until the next throw (at most HELD_MAX_SEC). Null when it is not known.
 */
export function discOnMap(
  flights: readonly MapFlight[],
  players: readonly MapPlayer[],
  t: number,
): { at: Vec2; trail: Vec2[]; flying: boolean } | null {
  const sorted = [...flights].sort((a, b) => a.points[0]!.t - b.points[0]!.t);
  for (const [i, f] of sorted.entries()) {
    const pts = f.points;
    const first = pts[0]!;
    const last = pts.at(-1)!;
    if (t >= first.t && t <= last.t) {
      let j = pts.findIndex((p) => p.t >= t);
      if (j <= 0) j = 1;
      const a = pts[j - 1]!;
      const b = pts[j]!;
      const k = b.t === a.t ? 1 : Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t)));
      const at: Vec2 = [a.at[0] + (b.at[0] - a.at[0]) * k, a.at[1] + (b.at[1] - a.at[1]) * k];
      const trail = pts.filter((p) => p.t >= t - TRAIL_SEC && p.t < t).map((p) => p.at);
      return { at, trail: [...trail, at], flying: true };
    }
    const nextStart = sorted[i + 1]?.points[0]!.t ?? Infinity;
    if (t > last.t && t < nextStart && t - last.t <= HELD_MAX_SEC && f.receiverTrackId !== null) {
      const holder = players.find((p) => p.trackId === f.receiverTrackId);
      if (holder) return { at: holder.at, trail: [], flying: false };
    }
  }
  return null;
}
