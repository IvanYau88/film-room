import type { TrackEnds, TrackLabel } from "./labels";
import { lookDistance, medianLook } from "./links";

/** A name that looks more like another player than like the player's other named tracks. File time. */
export interface OddName {
  trackId: number;
  playerId: string;
  /** The player it looks most like instead. */
  likePlayerId: string;
  /** Distance to the named player's other tracks over distance to the look-alike's: above 1 looks more like them. */
  ratio: number;
  startT: number;
  endT: number;
  fromTrackStart: boolean;
  toTrackEnd: boolean;
}

/** A name must cover this much of a track, and the track last this long, to be checked. */
const MIN_SHARE = 0.5;
const MIN_SEC = 2;
/** A player needs this many named tracks on the film for a fair comparison. */
const MIN_TRACKS = 3;
/** Listed from this ratio up: twice as close to someone else's look is worth a look. */
export const MIN_RATIO = 1.5;
export const MAX_LISTED = 60;

/**
 * Names to check: each named track's look against the median look of that player's other named tracks on
 * the film, and against every other player's. Listed when it is `MIN_RATIO` times closer to another player,
 * oddest first. A suspect, not a verdict: two players in similar clothes look alike, and a track that swapped
 * part-way looks half like each.
 */
export function oddNames(
  tracks: readonly TrackEnds[],
  labels: readonly TrackLabel[],
  hidden: ReadonlySet<number> = new Set(),
  confirmed: readonly { trackId: number; playerId: string }[] = [],
): OddName[] {
  const ok = new Set(confirmed.map((c) => `${c.trackId}:${c.playerId}`));
  const byId = new Map(tracks.map((t) => [t.trackId, t]));
  const named = new Map<string, { t: TrackEnds; l: TrackLabel }[]>();
  for (const l of labels) {
    const t = byId.get(l.trackId);
    if (!t?.look || hidden.has(t.trackId)) continue;
    const span = t.lastT - t.firstT;
    if (span < MIN_SEC || l.endT - l.startT < MIN_SHARE * span) continue;
    const list = named.get(l.playerId) ?? [];
    list.push({ t, l });
    named.set(l.playerId, list);
  }
  const players = [...named].filter(([, list]) => list.length >= MIN_TRACKS);
  const centres = new Map(players.map(([p, list]) => [p, medianLook(list.map((x) => x.t.look!))]));
  const out: OddName[] = [];
  for (const [playerId, list] of players) {
    for (const { t, l } of list) {
      const own = medianLook(list.filter((x) => x.t.trackId !== t.trackId).map((x) => x.t.look!));
      const dOwn = lookDistance(t.look, own);
      if (dOwn === null) continue;
      let best: { p: string; d: number } | null = null;
      for (const [other, c] of centres) {
        if (other === playerId) continue;
        const d = lookDistance(t.look, c);
        if (d !== null && (!best || d < best.d)) best = { p: other, d };
      }
      if (!best || best.d <= 0) continue;
      const ratio = dOwn / best.d;
      if (ratio < MIN_RATIO || ok.has(`${t.trackId}:${playerId}`)) continue;
      out.push({
        trackId: t.trackId,
        playerId,
        likePlayerId: best.p,
        ratio: Math.round(ratio * 100) / 100,
        startT: l.startT,
        endT: l.endT,
        fromTrackStart: l.startT <= t.firstT + 1e-6,
        toTrackEnd: l.endT >= t.lastT - 1e-6,
      });
    }
  }
  return out.sort((a, b) => b.ratio - a.ratio).slice(0, MAX_LISTED);
}
