/**
 * Reads a film's throws the way `possession.ts` needs them: where each went on the field, who stood where, who
 * moved first, and which player of each team was at either end of it.
 */
import { feet, type FieldSpec, type FrameMapping, type Vec2 } from "./field";
import { mirrors, onMapPoint, type FlightIn, throwsOnField } from "./field-map";
import { dropSinglePointSpikes, smoothPath, splitAtJumps, type Team } from "./field-metrics";
import type { Paths, TimedPoint } from "./cut-timing";
import { pullFrom } from "./goals";
import { leadAt, type PossessionThrow } from "./possession";
import type { TrackingFrame } from "./schema";

/** Everyone's smoothed path on the field, the same way round as the map draws it. */
export function fieldPaths(frames: readonly TrackingFrame[], mappings: readonly (FrameMapping | null)[], field: FieldSpec): Map<number, TimedPoint[][]> {
  const raw = new Map<number, TimedPoint[]>();
  for (const [k, frame] of frames.entries()) {
    const m = mappings[k];
    if (!m) continue;
    const mirrored = mirrors(m.homography);
    for (const det of frame.dets) {
      const p = onMapPoint(m.homography, feet(det.box), field, mirrored);
      if (!p) continue;
      const path = raw.get(det.track_id);
      if (path) path.push({ t: frame.t, p });
      else raw.set(det.track_id, [{ t: frame.t, p }]);
    }
  }
  return new Map(
    [...raw].map(([id, path]) => [
      id,
      splitAtJumps(dropSinglePointSpikes(path))
        .filter((piece) => piece.length >= 5)
        .map((piece) => smoothPath(piece)),
    ]),
  );
}

/** The disc leaves and meets a hand about this far down the body, as a share of height from the head. */
const HAND = 0.4;
/** The tracker sees the disc this many body heights into the throw, and loses it as far short of the catch. */
const SEEN_LATE = 1;
/** Nobody of a team within this many body heights: that team was not there. */
const REACH = 2.5;

/**
 * The player of each team at one end of a throw, matched in the picture: on the ground a disc at chest height
 * lands metres beyond the player holding it, more the lower the drone. `away` points from that end out of the
 * throw (picture widths and heights), since the disc is first seen a little way into it.
 */
export function atEnd(frame: TrackingFrame, disc: Vec2, away: Vec2, teams: ReadonlyMap<number, Team | null>, aspect: number): Record<Team, number | null> {
  const best: Record<Team, { id: number; d: number } | null> = { A: null, B: null };
  const len = Math.hypot(away[0] * aspect, away[1]);
  const dir: Vec2 = len > 0 ? [(away[0] * aspect) / len, away[1] / len] : [0, 0];
  for (const det of frame.dets) {
    const team = teams.get(det.track_id);
    if (!team) continue;
    const [x, y, w, h] = det.box;
    const dx = ((x + w / 2 - disc[0]) * aspect) / h - dir[0] * SEEN_LATE;
    const dy = (y + HAND * h - disc[1]) / h - dir[1] * SEEN_LATE;
    const d = Math.hypot(dx, dy);
    if (d <= REACH && d < (best[team]?.d ?? Infinity)) best[team] = { id: det.track_id, d };
  }
  return { A: best.A?.id ?? null, B: best.B?.id ?? null };
}

export interface ReadInput {
  flights: readonly FlightIn[];
  /** Only the people in play (`onlyInPlay`). */
  frames: readonly TrackingFrame[];
  mappings: readonly (FrameMapping | null)[];
  field: FieldSpec;
  teams: ReadonlyMap<number, Team | null>;
  paths: Paths;
  /** Picture width over height. */
  aspect: number;
  /** The coach's thrower per flight, when it says which team had the disc. */
  coach?: ReadonlyMap<number, Team>;
}

export function readThrows({ flights, frames, mappings, field, teams, paths, aspect, coach }: ReadInput): PossessionThrow[] {
  const onField = new Map(throwsOnField(flights, frames, mappings, field).map((t) => [t.flightId, t]));
  const team = (id: number | null) => (id === null ? null : (teams.get(id) ?? null));
  const nearest = (t: number) => {
    let lo = 0;
    let hi = frames.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (frames[mid]!.t < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const out: PossessionThrow[] = [];
  for (const f of flights) {
    const on = onField.get(f.flight_id);
    const k = nearest(f.first_t);
    const m = mappings[k];
    const first = f.points[0];
    const last = f.points.at(-1);
    if (!on || !m || !first || !last) continue;
    const mirrored = mirrors(m.homography);
    const next = f.points[Math.min(3, f.points.length - 1)]!;
    const prev = f.points[Math.max(0, f.points.length - 4)]!;
    out.push({
      flightId: f.flight_id,
      startT: f.first_t,
      endT: f.last_t,
      from: on.from,
      to: on.to,
      throwerTeam: team(f.thrower_track_id),
      receiverTeam: team(f.receiver_track_id),
      throwerBy: atEnd(frames[k]!, [...first.xy], [first.xy[0] - next.xy[0], first.xy[1] - next.xy[1]], teams, aspect),
      receiverBy: atEnd(frames[nearest(f.last_t)]!, [...last.xy], [last.xy[0] - prev.xy[0], last.xy[1] - prev.xy[1]], teams, aspect),
      pull: pullFrom(field, on) !== null,
      lead: leadAt(paths, teams, f.first_t),
      coach: coach?.get(f.flight_id) ?? null,
      players: frames[k]!.dets.flatMap((det) => {
        const at = onMapPoint(m.homography, feet(det.box), field, mirrored);
        return at ? [{ team: teams.get(det.track_id) ?? null, at }] : [];
      }),
    });
  }
  return out;
}
