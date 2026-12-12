/**
 * "Meet the team" (README "Meet the team"): before naming point by point, the film's looks are put in about as
 * many groups as players came, and the coach names each group for the player most of it is, saying "Not them"
 * to the rest. Every player then has looks from the start of the film, where naming point by point builds them
 * up a few clicks at a time. Pure, so the route and the naming check (`check.ts`) share it.
 */
import type { TrackEnds } from "./labels";
import { lookDistance } from "./links";

/** Only tracks this long are grouped: a short one's look is mostly noise. */
export const MEET_MIN_SEC = 10;
/** Tracks shown a group: the naming check's best (6 groups' worth of clicks lost to 4, 8 gained the most). */
export const MEET_SHOWN = 8;

/**
 * The `shown` most typical tracks of each of `k` groups of looks (k-means from a farthest-first start, so it is
 * the same every time), the biggest groups first. A track on screen at the same time as a more typical one of
 * its group is left out: one person cannot be both.
 */
export function lookGroups(tracks: readonly TrackEnds[], k: number, shown: number): TrackEnds[][] {
  const pts = tracks.filter((t) => t.look);
  if (pts.length === 0 || k < 1) return [];
  const d = (a: number[], b: number[]) => lookDistance(a, b) ?? Infinity;
  const longest = pts.reduce((a, b) => (b.lastT - b.firstT > a.lastT - a.firstT ? b : a));
  let centres = [longest.look!];
  const near = pts.map((t) => d(t.look!, longest.look!));
  while (centres.length < Math.min(k, pts.length)) {
    const far = near.indexOf(Math.max(...near));
    centres.push(pts[far]!.look!);
    pts.forEach((t, n) => (near[n] = Math.min(near[n]!, d(t.look!, pts[far]!.look!))));
  }
  let groupOf: number[] = [];
  for (let it = 0; it < 20; it++) {
    groupOf = pts.map((t) => centres.reduce((best, c, i) => (d(t.look!, c) < d(t.look!, centres[best]!) ? i : best), 0));
    centres = centres.map((c, i) => {
      const members = pts.filter((_, n) => groupOf[n] === i);
      return members.length ? c.map((_, x) => members.reduce((s, m) => s + m.look![x]!, 0) / members.length) : c;
    });
  }
  return centres
    .map((c, i) => pts.filter((_, n) => groupOf[n] === i).sort((a, b) => d(a.look!, c) - d(b.look!, c)))
    .filter((g) => g.length > 0)
    .sort((a, b) => b.length - a.length)
    .map((g) => {
      const out: TrackEnds[] = [];
      for (const t of g) {
        if (out.length >= shown) break;
        if (!out.some((o) => o.firstT < t.lastT && t.firstT < o.lastT)) out.push(t);
      }
      return out;
    });
}
