/**
 * The field map: a bird's-eye diagram of where everyone is, drawn beside the video. Built from the same
 * field mapping, team colours and in-play rule as the field numbers (`field-metrics.ts`), so it is an
 * estimate like them: it shows what the mapping puts where, not a survey.
 *
 * The server sends a window of mapped positions in field metres (`buildFieldMap`), the page draws them at
 * the playing time (`playersAt`, `markPairs`, `discOnMap`).
 */
import { feet, mirrors, onMapPoint, type FieldSpec, type FrameMapping, type Vec2 } from "./field";
import { polygonArea, type Team } from "./field-metrics";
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
/** With no thrower or catcher known, a player this close to where the disc lies is taken to hold it. */
const NEAR_HOLDER_M = 3;
/** Between throws the disc is drawn with whoever holds it, guessed from the throws either side, this long at most. */
const HELD_MAX_SEC = 30;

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
  /** Who threw it: the coach's pick when it is a track, else the tracker's guess. */
  throwerTrackId: number | null;
}

export interface FieldMapWindow {
  field: FieldSpec;
  frames: MapFrame[];
  flights: MapFlight[];
}

/** A disc flight as the tracker writes it: file time and normalized picture points. */
export interface FlightIn {
  flight_id: number;
  first_t: number;
  last_t: number;
  points: readonly { t: number; xy: readonly [number, number] }[];
  receiver_track_id: number | null;
  thrower_track_id: number | null;
  /** Where the tracker followed the disc back to the hand, when it did. */
  release?: { t: number } | null;
}

/**
 * A flight's points on the field (file time, metres), each through the mapping of the nearest mapped frame.
 * The disc is in the air, so where it projects onto the ground is a little off; near enough to draw.
 */
export function flightOnField(
  f: FlightIn,
  frames: readonly TrackingFrame[],
  mappings: readonly (FrameMapping | null)[],
  field: FieldSpec,
): { t: number; at: Vec2 }[] {
  const out: { t: number; at: Vec2 }[] = [];
  for (const p of f.points) {
    const k = nearestMapped(frames, mappings, p.t);
    const h = k >= 0 ? mappings[k]!.homography : null;
    const at = h ? onMapPoint(h, [p.xy[0], p.xy[1]], field, mirrors(h)) : null;
    if (at && onMap(field, at)) out.push({ t: p.t, at });
  }
  return out;
}

/** Throws at least this long get `nearLanding`: only these can be pulls (`goals.ts`). */
export const LANDING_CHECK_M = 40;
/** A player within this distance along the field of where a throw lands counts as near it. */
export const LANDING_NEAR_M = 25;

export interface ThrowOnField {
  flightId: number;
  /** Metres from where it left the hand to where it was caught, near enough. */
  m: number;
  /** The disc's first mapped point, field metres. */
  from: Vec2;
  /**
   * Where it was caught: the feet of the player nearest where the tracker lost the disc, when that player is on
   * the map then (the feet are on the ground, where the mapping is right), else the disc's last mapped point.
   */
  to: Vec2;
  /**
   * For a throw of LANDING_CHECK_M or more, the share of the people in play who stood within LANDING_NEAR_M
   * (along the field) of where it lands when it was thrown; null for a shorter throw or with nobody mapped then.
   * A pull goes to a team waiting at the far end, a long throw out of a pinned end zone to one or two runners.
   */
  nearLanding: number | null;
}

/**
 * Each flight on the field: how far it went, where it started and was caught, and who stood near where it
 * landed. Only flights wholly inside the frames, so a throw split across two windows is measured once, in the
 * window that holds it. Pass only the people in play in `frames` (`onlyInPlay`): the sideline is not a team.
 */
export function throwsOnField(
  flights: readonly FlightIn[],
  frames: readonly TrackingFrame[],
  mappings: readonly (FrameMapping | null)[],
  field: FieldSpec,
): ThrowOnField[] {
  const from = frames[0]?.t ?? Infinity;
  const to = frames.at(-1)?.t ?? -Infinity;
  const out: ThrowOnField[] = [];
  for (const f of flights) {
    if (f.first_t < from || f.last_t > to) continue;
    const pts = flightOnField(f, frames, mappings, field);
    if (pts.length < 2) continue;
    const start = pts[0]!.at;
    const end = receiverFeet(f, frames, mappings, field) ?? pts.at(-1)!.at;
    const m = Math.round(Math.hypot(end[0] - start[0], end[1] - start[1]) * 10) / 10;
    out.push({ flightId: f.flight_id, m, from: start, to: end, nearLanding: m >= LANDING_CHECK_M ? nearLanding(f, end, frames, mappings, field) : null });
  }
  return out;
}

function receiverFeet(f: FlightIn, frames: readonly TrackingFrame[], mappings: readonly (FrameMapping | null)[], field: FieldSpec): Vec2 | null {
  if (f.receiver_track_id === null) return null;
  const k = nearestMapped(frames, mappings, f.last_t);
  const det = k >= 0 ? frames[k]!.dets.find((d) => d.track_id === f.receiver_track_id) : undefined;
  if (!det) return null;
  const h = mappings[k]!.homography;
  const at = onMapPoint(h, feet(det.box), field, mirrors(h));
  return at && onMap(field, at) ? at : null;
}

function nearLanding(f: FlightIn, landing: Vec2, frames: readonly TrackingFrame[], mappings: readonly (FrameMapping | null)[], field: FieldSpec): number | null {
  const k = nearestMapped(frames, mappings, f.release?.t ?? f.first_t);
  if (k < 0) return null;
  const h = mappings[k]!.homography;
  const xs = frames[k]!.dets.flatMap((d) => {
    const at = onMapPoint(h, feet(d.box), field, mirrors(h));
    return at && onMap(field, at) ? [at[0]] : [];
  });
  return xs.length ? xs.filter((x) => Math.abs(x - landing[0]) <= LANDING_NEAR_M).length / xs.length : null;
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
  flights?: readonly FlightIn[];
  /** The coach's thrower picks by flight id (a track, or a roster player with no track). */
  picks?: Readonly<Record<string, number | { playerId: string }>>;
  /** Seconds to add to file time for YouTube time. */
  offsetSec: number;
}

/** How far off the field a mapped point may be and still be drawn (sideline steps, a layout out of bounds). */
const MARGIN_M = 3;

function onMap(field: FieldSpec, [x, y]: Vec2): boolean {
  return x >= -MARGIN_M && x <= field.length + MARGIN_M && y >= -MARGIN_M && y <= field.width + MARGIN_M;
}

/** Yards gained require both ends of the flight on one calibrated stretch. */
export function fullyMapped(f: FlightIn, frames: readonly TrackingFrame[], mappings: readonly (FrameMapping|null)[], field: FieldSpec): boolean {
  const first = nearestMapped(frames,mappings,f.first_t);
  const last = nearestMapped(frames,mappings,f.last_t);
  if (first<0 || last<=first || Math.abs(frames[first]!.t-f.first_t)>.15 || Math.abs(frames[last]!.t-f.last_t)>.15) return false;
  const origin = mappings[first]!.anchorId;
  for (let i=first;i<=last;i++) if (mappings[i]?.anchorId !== origin) return false;
  const path = flightOnField(f,frames,mappings,field);
  return path[0]?.t === f.first_t && path.at(-1)?.t === f.last_t;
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
export function buildFieldMap({ frames, mappings, field, teams, nameAt, inPlay, hidden, flights = [], picks = {}, offsetSec }: MapInput): FieldMapWindow {
  const out: MapFrame[] = [];
  let next = -Infinity;
  for (const [k, frame] of frames.entries()) {
    const m = mappings[k];
    if (!m || frame.t < next) continue;
    next = frame.t + 1 / MAP_HZ;
    const playing = inPlay?.[k] ?? null;
    const players: MapPlayer[] = [];
    const mirrored = mirrors(m.homography);
    for (const det of frame.dets) {
      if (hidden?.has(det.track_id) || (playing && !playing.has(det.track_id))) continue;
      const at = onMapPoint(m.homography, feet(det.box), field, mirrored);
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
    const points: MapDiscPoint[] = flightOnField(f, frames, mappings, field).map((p) => ({ t: round1(p.t + offsetSec), at: round(p.at) }));
    const pick = picks[String(f.flight_id)];
    const throwerTrackId = typeof pick === "number" ? pick : typeof pick === "object" ? null : f.thrower_track_id;
    if (points.length >= 2) mapFlights.push({ flightId: f.flight_id, points, receiverTrackId: f.receiver_track_id, throwerTrackId });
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

/** Seconds of a followed player's path drawn behind them. */
export const FOLLOW_TRAIL_SEC = 5;

/** Who the coach follows on the map: a named player (across their tracks), or one unnamed track. */
export type Followed = { playerId: string } | { trackId: number };

export function isFollowed(p: Pick<MapPlayer, "playerId" | "trackId">, who: Followed | null): boolean {
  if (!who) return false;
  return "playerId" in who ? p.playerId === who.playerId : p.playerId === null && p.trackId === who.trackId;
}

/**
 * A followed player's path over the `sec` up to t, from the position frames, ending where they are at t. Breaks
 * where they were not on the map for over a second (each piece is drawn on its own), so a gap is not a run.
 */
export function followPath(frames: readonly MapFrame[], who: Followed, t: number, sec = FOLLOW_TRAIL_SEC): Vec2[][] {
  const pieces: Vec2[][] = [];
  let cur: Vec2[] = [];
  let lastT = -Infinity;
  for (const f of frames) {
    if (f.t < t - sec) continue;
    if (f.t > t) break;
    const p = f.players.find((q) => isFollowed(q, who));
    if (!p) continue;
    if (f.t - lastT > 1 && cur.length) {
      pieces.push(cur);
      cur = [];
    }
    cur.push(p.at);
    lastT = f.t;
  }
  const now = playersAt(frames, t).find((q) => isFollowed(q, who));
  if (now && cur.length && t - lastT <= 1) cur.push(now.at);
  if (cur.length) pieces.push(cur);
  return pieces.filter((piece) => piece.length > 1);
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

/** Where the disc is: in the air, or with the player holding it (`holder`), or where a flight ended or starts. */
export interface MapDisc {
  at: Vec2;
  /** The last TRAIL_SEC of the flight, ending at `at`; empty when the disc is not flying. */
  trail: Vec2[];
  flying: boolean;
  /** The track holding it, when it is with a player on the map. */
  holder: number | null;
}

/**
 * The disc at YouTube time t. In the air: blended between its points with a trail of the last TRAIL_SEC.
 * Between throws: with the catcher of the last throw or the thrower of the next, whichever is nearer in time
 * (both within HELD_MAX_SEC), on them when they are on the map, else where that flight ended or starts (with
 * the player standing there, if one is within NEAR_HOLDER_M).
 * Null when no throw is near enough to tell.
 */
export function discOnMap(flights: readonly MapFlight[], players: readonly MapPlayer[], t: number): MapDisc | null {
  const sorted = [...flights].sort((a, b) => a.points[0]!.t - b.points[0]!.t);
  let before: MapFlight | null = null;
  let after: MapFlight | null = null;
  for (const f of sorted) {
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
      return { at, trail: [...trail, at], flying: true, holder: null };
    }
    if (last.t < t) before = f;
    else if (!after && first.t > t) after = f;
  }
  const sinceCatch = before ? t - before.points.at(-1)!.t : Infinity;
  const untilThrow = after ? after.points[0]!.t - t : Infinity;
  if (Math.min(sinceCatch, untilThrow) > HELD_MAX_SEC) return null;
  const [trackId, spot] =
    sinceCatch <= untilThrow ? [before!.receiverTrackId, before!.points.at(-1)!.at] : [after!.throwerTrackId, after!.points[0]!.at];
  const holder =
    (trackId === null ? undefined : players.find((p) => p.trackId === trackId)) ??
    players
      .map((p) => ({ p, d: Math.hypot(p.at[0] - spot[0], p.at[1] - spot[1]) }))
      .filter((x) => x.d <= NEAR_HOLDER_M)
      .sort((a, b) => a.d - b.d)[0]?.p;
  return holder ? { at: holder.at, trail: [], flying: false, holder: holder.trackId } : { at: spot, trail: [], flying: false, holder: null };
}

/** Open lanes reach at most this far from the disc: a long huck. */
export const LANE_RANGE_M = 45;
/** A defender blocks a lane this far either side of where they stand (arms and a step). */
const REACH_M = 1.5;
/** And this much angle more either side, for the ground they make up while the disc flies. */
const CLOSE_RAD = 0.05;
/** Directions the fan is drawn in, all the way round. */
const LANE_STEPS = 180;

/**
 * The open space around the disc: in each direction, how far a throw goes before a defender is in its way
 * (their reach plus a little closing speed, so a near defender, the mark above all, cuts off a wide cone and a
 * far one a narrow one), or the field ends, or LANE_RANGE_M. Returned as the outline of that fan, to draw as
 * cones of open field the way the defence leaves them. A rough picture, not a throwing model.
 */
export function openLanes(from: Vec2, defenders: readonly Vec2[], field: Pick<FieldSpec, "length" | "width">): Vec2[] {
  const blocks = defenders
    .map(([x, y]) => {
      const d = Math.hypot(x - from[0], y - from[1]);
      return { d, angle: Math.atan2(y - from[1], x - from[0]), half: Math.atan2(REACH_M, d) + CLOSE_RAD };
    })
    .filter((b) => b.d > 0.01);
  const out: Vec2[] = [];
  for (let i = 0; i < LANE_STEPS; i++) {
    const a = (2 * Math.PI * i) / LANE_STEPS - Math.PI;
    let r = Math.min(LANE_RANGE_M, toEdge(from, a, field));
    for (const b of blocks) {
      let diff = Math.abs(a - b.angle);
      if (diff > Math.PI) diff = 2 * Math.PI - diff;
      if (diff < b.half) r = Math.min(r, Math.max(0, b.d - REACH_M));
    }
    out.push([from[0] + r * Math.cos(a), from[1] + r * Math.sin(a)]);
  }
  return out;
}

/** Distance from `from` in direction `a` to the edge of the field (0 when `from` is off it). */
function toEdge(from: Vec2, a: number, { length, width }: Pick<FieldSpec, "length" | "width">): number {
  const [x, y] = from;
  if (x < 0 || x > length || y < 0 || y > width) return 0;
  const dx = Math.cos(a);
  const dy = Math.sin(a);
  const tx = dx > 1e-9 ? (length - x) / dx : dx < -1e-9 ? -x / dx : Infinity;
  const ty = dy > 1e-9 ? (width - y) / dy : dy < -1e-9 ? -y / dy : Infinity;
  return Math.min(tx, ty);
}

/** Live field control from the exact polygons already drawn on the map. */
export function zoneShares(cells: readonly { player: { team: Team }; shape: Vec2[] }[]): Record<Team, number> | null {
  const area = { A: 0, B: 0 };
  const seen = new Set<Team>();
  for (const { player, shape } of cells) {
    seen.add(player.team);
    area[player.team] += polygonArea(shape);
  }
  const total = area.A + area.B;
  return seen.size === 2 && total > 0 ? { A: area.A / total, B: area.B / total } : null;
}

/** SoccerMap's team width and length, on the unrotated field, for the players visible in each shirt group. */
export function teamShape(players: readonly Pick<MapPlayer, "at" | "team">[], team: Team, field: Pick<FieldSpec, "length" | "width">) {
  const points = players.filter((p) => p.team === team);
  if (points.length < 2) return null;
  const span = (axis: 0 | 1, limit: number) => {
    const values = points.map(({ at }) => Math.min(limit, Math.max(0, at[axis])));
    return Math.max(...values) - Math.min(...values);
  };
  return { width: span(1, field.width), depth: span(0, field.length) };
}

/**
 * Each player's zone: the part of the field nearer to them than to anyone else, as a polygon (the Voronoi cells
 * the space control numbers count on a grid, `spaceControl`). The field is cut, for every other player, along the
 * line halfway between the two. Distance only: how fast anyone is running is left out.
 */
export function zones<P extends { at: Vec2 }>(players: readonly P[], { length, width }: Pick<FieldSpec, "length" | "width">): { player: P; shape: Vec2[] }[] {
  // Coincident detections tie everywhere. Give the first one the zone, just as spaceControl does.
  return players.map((player, index) => {
    const [x, y] = player.at;
    if (players.some((p, k) => k < index && p.at[0] === x && p.at[1] === y)) return { player, shape: [] };
    let shape: Vec2[] = [[0, 0], [length, 0], [length, width], [0, width]];
    for (const o of players) {
      const [nx, ny] = [o.at[0] - x, o.at[1] - y];
      if (o === player || (nx === 0 && ny === 0)) continue;
      // Below zero on this player's side of the halfway line.
      const past = (p: Vec2) => (p[0] - x - nx / 2) * nx + (p[1] - y - ny / 2) * ny;
      shape = shape.flatMap((p, k) => {
        const q = shape[(k + 1) % shape.length]!;
        const [a, b] = [past(p), past(q)];
        const keep: Vec2[] = a <= 0 ? [p] : [];
        return a <= 0 === b <= 0 ? keep : [...keep, [p[0] + ((q[0] - p[0]) * a) / (a - b), p[1] + ((q[1] - p[1]) * a) / (a - b)] as Vec2];
      });
    }
    return { player, shape };
  });
}
