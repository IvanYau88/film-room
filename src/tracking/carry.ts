import type { TrackEnds } from "./labels";

/**
 * Putting the same tracking result into a film again (a re-tagged copy of the result, for instance) must not
 * cost the coach their work. These decide whether a delivery is the same tracking as the film's run, and which
 * tracks stay hidden.
 */

interface RunTracks {
  jobId: string;
  tracks: TrackEnds[];
}

const sameBox = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * True when `next` is the very tracking `old` came from: the same job, with every track the same person in the same
 * place (id, first and last time and box). Names, hidden marks and the like point at track ids, so they only carry
 * over when those ids still mean what they did.
 */
export function sameTracking(old: RunTracks, next: RunTracks): boolean {
  if (old.jobId !== next.jobId || old.tracks.length !== next.tracks.length) return false;
  const byId = new Map(old.tracks.map((t) => [t.trackId, t]));
  return next.tracks.every((t) => {
    const o = byId.get(t.trackId);
    return !!o && o.firstT === t.firstT && o.lastT === t.lastT && sameBox(o.firstBox, t.firstBox) && sameBox(o.lastBox, t.lastBox);
  });
}

/**
 * Hidden tracks after the same tracking is delivered again. A coach's own marks stay. A suggestion of the old
 * result (a track it tagged as off the field) follows the new result: hidden while still tagged, shown once the
 * tracker no longer tags it. A track the new result tags is hidden too unless the old result already tagged it,
 * where the coach has seen the suggestion and a track that is visible now was restored on purpose.
 */
export function carriedHidden(oldHidden: readonly number[], oldTracks: readonly TrackEnds[], newlyHidden: readonly number[]): number[] {
  const wasTagged = new Set(oldTracks.filter((t) => t.offField).map((t) => t.trackId));
  const isTagged = new Set(newlyHidden);
  const ids = new Set(oldHidden.filter((id) => !wasTagged.has(id) || isTagged.has(id)));
  for (const id of newlyHidden) if (!wasTagged.has(id)) ids.add(id);
  return [...ids].sort((a, b) => a - b);
}

// ---- carrying names to a new tracking of the same film ----

export interface CarryParams {
  /** A new box is the same person as an old one when they overlap at least this much (IoU). */
  minIou: number;
  /** Frames of the two runs this far apart (seconds) are the same moment. */
  maxDtSec: number;
  /** A run of matches shorter than this many frames carries nothing. */
  minFrames: number;
  /** A new track is named whole when one player's matches cover at least this share of its frames. */
  wholeShare: number;
  /** An old track hidden or rejected moves to the new track that overlaps it on at least this share of its frames. */
  trackShare: number;
}

export const DEFAULT_CARRY: CarryParams = { minIou: 0.5, maxDtSec: 0.04, minFrames: 3, wholeShare: 0.8, trackShare: 0.6 };

interface Det {
  track_id: number;
  box: readonly number[];
}
interface Frame {
  t: number;
  dets: readonly Det[];
}
interface Named {
  trackId: number;
  playerId: string;
  startT: number;
  endT: number;
}

/** The coach's marks on the old tracks, and the tracker's off-field tags on both trackings. */
export interface CarryMarks {
  /** Old tracks hidden: the coach's "Not a player" and the tracker's tags the coach left as they were. */
  hidden: readonly number[];
  /** Old tracks the tracker tagged as off the field. */
  tagged: readonly number[];
  opponents: readonly number[];
  /** New tracks the tracker tagged as off the field. */
  newlyHidden: readonly number[];
}

export interface CarriedNames {
  labels: Named[];
  /** New tracks hidden, and marked as the other team. */
  hidden: number[];
  opponents: number[];
  /** Old track -> the new track that overlaps it most, for hidden marks and "Not them" answers. */
  trackMap: Map<number, number>;
  /** Old labels that carried to no new track. */
  unmatched: Named[];
}

function iou(a: readonly number[], b: readonly number[]): number {
  const x1 = Math.max(a[0]!, b[0]!);
  const y1 = Math.max(a[1]!, b[1]!);
  const x2 = Math.min(a[0]! + a[2]!, b[0]! + b[2]!);
  const y2 = Math.min(a[1]! + a[3]!, b[1]! + b[3]!);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const union = a[2]! * a[3]! + b[2]! * b[3]! - inter;
  return union > 0 ? inter / union : 0;
}

/** The new frame at the same moment as `t`, if any (frames sorted by t). */
function frameAt(frames: readonly Frame[], t: number, maxDt: number): Frame | undefined {
  let lo = 0;
  let hi = frames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid]!.t < t) lo = mid + 1;
    else hi = mid;
  }
  let best: Frame | undefined;
  for (const k of [lo - 1, lo]) {
    const f = frames[k];
    if (f && Math.abs(f.t - t) <= maxDt && (!best || Math.abs(f.t - t) < Math.abs(best.t - t))) best = f;
  }
  return best;
}

/**
 * The coach's names moved from an earlier tracking of the same film to a new one (another job: new track ids).
 * Each old named box is matched, frame by frame, to the new box that overlaps it most; a player's matches on a
 * new track become a name over that stretch, or over the whole new track when they cover most of it. Names
 * that would put two players on one new track at once, or one player on two, are left out and listed, so the
 * coach checks them rather than inherit a wrong name.
 *
 * Marks are for a whole track, and at a crossing the new tracking can put a marked person and a named one on one new
 * track. It then takes the name or the mark, never both (a name on a marked track counts for nobody): the name,
 * unless it covers so little of the track that the rest is as good as all of it (`wholeShare`), as when two people
 * overlap for a moment. The new tracking's own off-field tag is no coach mark: it never costs a name, however short,
 * and does not hide a track the coach named or restored.
 */
export function carryNames(
  oldFrames: readonly Frame[],
  newFrames: readonly Frame[],
  labels: readonly Named[],
  params: CarryParams = DEFAULT_CARRY,
  marks: CarryMarks = { hidden: [], tagged: [], opponents: [], newlyHidden: [] },
): CarriedNames {
  const byTrack = new Map<number, Named[]>();
  for (const l of labels) byTrack.set(l.trackId, [...(byTrack.get(l.trackId) ?? []), l]);
  const newSpan = new Map<number, { first: number; last: number; frames: number }>();
  for (const f of newFrames) {
    for (const d of f.dets) {
      const s = newSpan.get(d.track_id);
      if (s) {
        s.last = f.t;
        s.frames++;
      } else newSpan.set(d.track_id, { first: f.t, last: f.t, frames: 1 });
    }
  }
  // (new track) -> times each player matched there; (old track) -> new track -> frames.
  const votes = new Map<number, Array<{ t: number; playerId: string; labels: Named[] }>>();
  const overlap = new Map<number, Map<number, number>>();
  const oldCount = new Map<number, number>();
  for (const f of oldFrames) {
    const g = frameAt(newFrames, f.t, params.maxDtSec);
    for (const d of f.dets) {
      oldCount.set(d.track_id, (oldCount.get(d.track_id) ?? 0) + 1);
      if (!g) continue;
      let best: Det | undefined;
      let bestIou = params.minIou;
      for (const e of g.dets) {
        const v = iou(d.box, e.box);
        if (v >= bestIou) {
          bestIou = v;
          best = e;
        }
      }
      if (!best) continue;
      const m = overlap.get(d.track_id) ?? new Map<number, number>();
      m.set(best.track_id, (m.get(best.track_id) ?? 0) + 1);
      overlap.set(d.track_id, m);
      const here = byTrack.get(d.track_id)?.filter((l) => l.startT <= f.t && f.t <= l.endT) ?? [];
      const playerId = here[0]?.playerId;
      // Two names of one player can touch on this very frame: it carries both.
      if (playerId) votes.set(best.track_id, [...(votes.get(best.track_id) ?? []), { t: g.t, playerId, labels: here.filter((l) => l.playerId === playerId) }]);
    }
  }
  // Runs of one player on each new track.
  const proposed: Array<Named & { frames: number; from: Set<Named> }> = [];
  for (const [trackId, list] of votes) {
    list.sort((a, b) => a.t - b.t);
    const span = newSpan.get(trackId)!;
    const players = new Set(list.map((v) => v.playerId));
    if (players.size === 1 && list.length >= params.wholeShare * span.frames) {
      proposed.push({ trackId, playerId: list[0]!.playerId, startT: span.first, endT: span.last, frames: list.length, from: new Set(list.flatMap((v) => v.labels)) });
      continue;
    }
    let start = 0;
    for (let k = 1; k <= list.length; k++) {
      if (k < list.length && list[k]!.playerId === list[start]!.playerId) continue;
      if (k - start >= params.minFrames) {
        proposed.push({
          trackId,
          playerId: list[start]!.playerId,
          startT: list[start]!.t,
          endT: list[k - 1]!.t,
          frames: k - start,
          from: new Set(list.slice(start, k).flatMap((v) => v.labels)),
        });
      }
      start = k;
    }
  }
  // One player in one place at a time: of two overlapping names for the same player, the longer one stays.
  proposed.sort((a, b) => b.frames - a.frames);
  const kept: typeof proposed = [];
  for (const p of proposed) {
    const clash = kept.some(
      (k) =>
        k.startT <= p.endT &&
        p.startT <= k.endT &&
        (k.playerId === p.playerId ? k.trackId !== p.trackId : k.trackId === p.trackId),
    );
    if (!clash) kept.push(p);
  }
  const trackMap = new Map<number, number>();
  for (const [oldId, m] of overlap) {
    const [best, n] = [...m].reduce((a, b) => (b[1] > a[1] ? b : a));
    if (n >= params.trackShare * (oldCount.get(oldId) ?? Infinity)) trackMap.set(oldId, best);
  }
  const moved = (ids: readonly number[]) => new Set(ids.flatMap((id) => trackMap.get(id) ?? []));
  /** Names on new track `id` from old tracks without the mark: the ones that cannot stand beside it. */
  const against = (id: number, marked: readonly number[]) => kept.filter((k) => k.trackId === id && [...k.from].some((l) => !marked.includes(l.trackId)));
  const lost = new Set<(typeof kept)[number]>();
  const settle = (ids: Iterable<number>, marked: readonly number[]) =>
    [...new Set(ids)]
      .filter((id) => {
        const names = against(id, marked);
        const frames = names.reduce((n, k) => n + k.frames, 0);
        if (names.length && frames >= (1 - params.wholeShare) * newSpan.get(id)!.frames) return false;
        for (const k of names) lost.add(k);
        return true;
      })
      .sort((a, b) => a - b);
  const coachHidden = settle(moved(marks.hidden.filter((id) => !marks.tagged.includes(id))), marks.hidden);
  const opponents = settle(moved(marks.opponents), marks.opponents);
  const stillHidden = moved(marks.hidden);
  const restored = moved(marks.tagged.filter((id) => !marks.hidden.includes(id)));
  const tagHidden = marks.newlyHidden.filter((id) => (stillHidden.has(id) || !restored.has(id)) && against(id, marks.hidden).every((k) => lost.has(k)));
  const hidden = [...new Set([...coachHidden, ...tagHidden])].sort((a, b) => a - b);
  const named = kept.filter((k) => !lost.has(k));
  const carriedFrom = new Set(named.flatMap((k) => [...k.from]));
  return {
    labels: named
      .map(({ trackId, playerId, startT, endT }) => ({ trackId, playerId, startT, endT }))
      .sort((a, b) => a.trackId - b.trackId || a.startT - b.startT),
    hidden,
    opponents,
    trackMap,
    unmatched: labels.filter((l) => !carriedFrom.has(l)),
  };
}
