import type { FieldSpec } from "./field";
import type { ThrowOnField } from "./field-map";
import type { Throw } from "./throws";

/**
 * Goals: the stretches of film where the tracking says a point ended in a goal, for the coach to mark. Pure.
 *
 * A catch in an end zone is not enough. From a drone the tracker cannot tell a catch from a drop or a block,
 * it often never sees the scoring throw at all, and teams catch pulls and pick up turnovers in the end zone
 * they defend. The game's own shape says more: after a goal the scoring team pulls from the end zone it
 * scored in, and edited film cuts from a goal to the next point. So a pull from end E, or a catch in an end
 * zone with a cut right after it, means the point before ended with a goal in E, somewhere in a stretch the
 * coach can jump to. On the BBQ vs Dreadnought film, checked against the coach's own goal times
 * (`scripts/eval/goals-survey.ts`), this found 8 of 9 goals with 2 false; a catch in an end zone alone found 2
 * with 13 false. Which catch scored is only a hint: the toss after a goal lands in the same end zone.
 */

export type End = "A" | "B";

/** A pull flies at least this far. */
export const PULL_MIN_M = 50;
/** A pull leaves from inside an end zone or within this distance of its goal line. */
export const PULL_LINE_M = 10;
/**
 * At a pull the receiving team waits at the far end: about half the people in play stand near where it lands.
 * A long throw out of a pinned end zone has a runner or two there. On the BBQ film every pull read 50% and every
 * such long throw 0% (in play is at most two lines of seven).
 */
export const PULL_SPLIT = 0.25;
/** The point a pull ends was played in at most this long before it; with no throw in it, the pull starts a half. */
export const POINT_LOOKBACK_SEC = 30;
/** A cut or the film's end this soon after a catch in an end zone is the edit skipping from a goal to the next point. */
export const CUT_AFTER_GOAL_SEC = 5;
/** A catch this close to the goal line, either side, may be in: the mapping and the feet are a metre or so off. */
export const GOAL_LINE_BAND_M = 1.5;
/** A scoring throw moves the disc at least this far toward the end zone; a toss after the goal does not. */
export const TOWARD_GOAL_M = 3;

export interface GoalStretch {
  /** The end zone the goal was scored in. */
  end: End;
  /** YouTube time of the stretch the goal is in. */
  from: number;
  to: number;
  /** The throw that most likely scored, when one moved the disc into that end zone; a hint, never applied. */
  likely: { flightId: number; at: number } | null;
  /** What says a goal was scored: the next point's pull, or a cut right after a catch in the end zone. */
  why: "pull" | "cut";
}

/** Metres past end `end`'s goal line into its end zone (negative: short of it). x runs from end A's back line. */
export function depthIn(field: FieldSpec, x: number, end: End): number {
  return end === "A" ? field.endzone - x : x - (field.length - field.endzone);
}

/** The end zone a throw was caught in or on the line of, if any. */
export function caughtIn(field: FieldSpec, t: ThrowOnField): End | null {
  const end: End = depthIn(field, t.to[0], "A") >= depthIn(field, t.to[0], "B") ? "A" : "B";
  return depthIn(field, t.to[0], end) >= -GOAL_LINE_BAND_M ? end : null;
}

/** The end a throw was pulled from, if it is a pull. */
export function pullFrom(field: FieldSpec, t: ThrowOnField): End | null {
  if (field.endzone <= 0 || t.m < PULL_MIN_M || t.nearLanding === null || t.nearLanding < PULL_SPLIT) return null;
  const end: End = t.to[0] < t.from[0] ? "B" : "A";
  return depthIn(field, t.from[0], end) >= -PULL_LINE_M ? end : null;
}

/** How far a throw moved the disc toward end `end`'s back line. */
function toward(t: ThrowOnField, end: End): number {
  return end === "B" ? t.to[0] - t.from[0] : t.from[0] - t.to[0];
}

/**
 * Where the point ended with a goal, in film order. `onField` holds the throws on the field by flight id
 * (`throwsOnField`); `edges` are the YouTube times the film cuts to another shot, and the end of the tracked
 * film. A field with no end zones (soccer paint) has no goals to find.
 */
export function goalStretches(
  throws: readonly Throw[],
  onField: ReadonlyMap<number, ThrowOnField>,
  field: FieldSpec,
  edges: readonly number[],
): GoalStretch[] {
  if (field.endzone <= 0) return [];
  const sorted = [...throws].sort((a, b) => a.startSec - b.startSec);
  const scoredIn = (t: Throw, end: End): boolean => {
    const f = onField.get(t.flightId);
    return !t.incomplete && f !== undefined && caughtIn(field, f) === end;
  };
  const out: GoalStretch[] = [];
  for (const p of sorted) {
    const f = onField.get(p.flightId);
    const end = f ? pullFrom(field, f) : null;
    if (!end) continue;
    const point = sorted.filter((t) => t !== p && t.endSec <= p.startSec && t.endSec >= p.startSec - POINT_LOOKBACK_SEC);
    if (!point.length) continue;
    const scorer = point.find((t) => scoredIn(t, end) && toward(onField.get(t.flightId)!, end) >= TOWARD_GOAL_M);
    out.push({
      end,
      from: point[0]!.startSec,
      to: p.startSec,
      likely: scorer ? { flightId: scorer.flightId, at: scorer.endSec } : null,
      why: "pull",
    });
  }
  for (const c of sorted) {
    const f = onField.get(c.flightId);
    const end = f ? caughtIn(field, f) : null;
    if (!end || c.incomplete) continue;
    const edge = edges.find((e) => e >= c.endSec && e - c.endSec <= CUT_AFTER_GOAL_SEC);
    if (edge === undefined) continue;
    if (sorted.some((o) => o.startSec > c.endSec && o.startSec < edge)) continue;
    if (out.some((s) => c.endSec >= s.from && c.endSec <= s.to)) continue;
    out.push({ end, from: c.startSec, to: edge, likely: { flightId: c.flightId, at: c.endSec }, why: "cut" });
  }
  return out.sort((a, b) => a.from - b.from);
}

/** A mark the coach made this close to a stretch answers it. */
export const GOAL_MATCH_SEC = 4;

/** The stretches the coach has not answered yet: no goal or "not a goal" marked in or near them. */
export function openStretches(stretches: readonly GoalStretch[], marks: readonly { atSec: number }[]): GoalStretch[] {
  return stretches.filter((s) => !marks.some((m) => m.atSec >= s.from - GOAL_MATCH_SEC && m.atSec <= s.to + GOAL_MATCH_SEC));
}

/** A throw ending this close to where the coach marks a goal is the scoring throw. */
const SCORING_THROW_SEC = 2;

/**
 * Who scored and who threw it, from the named throw ending nearest `atSec`, for the coach to check. A bobble
 * shows as a short throw from the catcher to themselves; the assist is then the throw before it.
 */
export function prefillGoal(throws: readonly Throw[], atSec: number): { scorerId: string | null; assistId: string | null } {
  const sorted = [...throws].sort((a, b) => a.endSec - b.endSec);
  let best = -1;
  for (const [k, t] of sorted.entries()) {
    if (Math.abs(t.endSec - atSec) > SCORING_THROW_SEC || t.incomplete) continue;
    if (best < 0 || Math.abs(t.endSec - atSec) < Math.abs(sorted[best]!.endSec - atSec)) best = k;
  }
  if (best < 0) return { scorerId: null, assistId: null };
  const t = sorted[best]!;
  const scorerId = t.receiver.playerId;
  let assistId = t.thrower.playerId;
  if (scorerId && assistId === scorerId) {
    const before = sorted.slice(0, best).reverse().find((o) => !o.incomplete && o.receiver.playerId === scorerId);
    assistId = before?.thrower.playerId ?? null;
  }
  return { scorerId, assistId: assistId === scorerId ? null : assistId };
}

/** Windows of film (YouTube time) to read throws in, each within a route's limit, overlapping so no throw is cut. */
export function goalWindows(from: number, to: number, size = 300, overlap = 15): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  for (let start = from; start < to; ) {
    // Ends on whole seconds: from a fractional start, start + size can round to just over the route's limit.
    const end = Math.min(to, Math.floor(start) + size);
    out.push({ start, end });
    if (end >= to) break;
    start = end - overlap;
  }
  return out;
}
