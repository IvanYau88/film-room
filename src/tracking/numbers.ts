/**
 * Jersey numbers on tracks: how many times the number reader read each number on a track's back
 * (`TrackEnds.jersey`), and which roster player that points to. Suggestions only: "Find all" lists the
 * tracks for the coach to accept, and nothing is named without a click.
 *
 * A track says a number when that number leads the next most read one by `minMargin` reads. A lone digit
 * needs `minMarginSingle`: half of a two-digit number (the 4 of 14 or 34) reads as one, so single digits
 * are the reader's commonest mistake. Two tracks on screen at the same time cannot both be one player, so
 * when they say the same number neither is trusted (`ambiguous`).
 */
import type { TrackEnds } from "./labels";

export interface NumberRules {
  minMargin: number;
  minMarginSingle: number;
  /** Tracks sharing more than this many seconds of screen time are on screen together. */
  overlapSec: number;
}

/** Fitted on the BBQ game film (README "Jersey numbers"): 2 to 3 errors per 100 tracks named. */
export const DEFAULT_NUMBER_RULES: NumberRules = { minMargin: 2, minMarginSingle: 3, overlapSec: 1 };

/** A jersey number as the roster stores it: one or two digits, "00" kept as written. */
export const JERSEY_NUMBER = /^\d{1,2}$/;

export interface TrackNumber {
  number: string;
  /** Reads of `number`. */
  votes: number;
  /** Reads of `number` minus reads of the next most read number. */
  margin: number;
}

/** The number a track says, or null when it was read too few times or too evenly. */
export function trackNumber(t: Pick<TrackEnds, "jersey">, rules: NumberRules = DEFAULT_NUMBER_RULES): TrackNumber | null {
  const votes = Object.entries(t.jersey ?? {}).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const top = votes[0];
  if (!top) return null;
  const margin = top[1] - (votes[1]?.[1] ?? 0);
  const need = top[0].length === 1 ? rules.minMarginSingle : rules.minMargin;
  return margin >= need ? { number: top[0], votes: top[1], margin } : null;
}

/**
 * The roster number a track says, reading only numbers someone on the team wears. A lone digit that is part
 * of a teammate's two-digit number (4 when 24 is on the roster) does not count: on drone film half of a
 * two-digit number reads as one, which made a third of the reads on the BBQ film wrong.
 */
export function rosterNumber(
  t: Pick<TrackEnds, "jersey">,
  roster: ReadonlySet<string>,
  rules: NumberRules = DEFAULT_NUMBER_RULES,
): TrackNumber | null {
  const trusted = (n: string) => roster.has(n) && (n.length === 2 || ![...roster].some((r) => r !== n && r.includes(n)));
  const jersey = Object.fromEntries(Object.entries(t.jersey ?? {}).filter(([n]) => trusted(n)));
  return trackNumber({ jersey }, { ...rules, minMarginSingle: rules.minMargin });
}

export interface NumberMatch extends TrackNumber {
  trackId: number;
  /** File time. */
  firstT: number;
  lastT: number;
  /** Another track saying the same number is on screen at the same time, so this one is not trusted. */
  ambiguous: boolean;
}

/** Tracks that say `number`, in time order, leaving out `skip` (named, hidden, other team). */
export function numberMatches(
  number: string,
  tracks: readonly TrackEnds[],
  skip: ReadonlySet<number> = new Set(),
  rules: NumberRules = DEFAULT_NUMBER_RULES,
): NumberMatch[] {
  // Every track saying the number counts against overlaps, named ones too: a named #31 on screen means an
  // unnamed #31 at the same moment is someone else.
  const all = tracks
    .flatMap((t) => {
      const n = trackNumber(t, rules);
      return n && n.number === number ? [{ ...n, trackId: t.trackId, firstT: t.firstT, lastT: t.lastT }] : [];
    })
    .sort((a, b) => a.firstT - b.firstT || a.trackId - b.trackId);
  const together = (a: { firstT: number; lastT: number }, b: { firstT: number; lastT: number }) =>
    Math.min(a.lastT, b.lastT) - Math.max(a.firstT, b.firstT) > rules.overlapSec;
  return all
    .filter((m) => !skip.has(m.trackId))
    .map((m) => ({ ...m, ambiguous: all.some((o) => o.trackId !== m.trackId && together(o, m)) }));
}

/**
 * Whether a track clearly says another player's number, so looks alone should not offer it for this one.
 * Only numbers on the same roster count: a number nobody wears is a misread, not evidence.
 */
export function saysOtherNumber(
  t: Pick<TrackEnds, "jersey">,
  own: string | null,
  roster: ReadonlySet<string>,
  rules: NumberRules = DEFAULT_NUMBER_RULES,
): boolean {
  const n = trackNumber(t, rules);
  return n !== null && n.number !== own && roster.has(n.number);
}

export interface NumberSummary {
  playerId: string;
  number: string;
  /** Unnamed tracks saying the player's number that "Find all" would accept. */
  tracks: number;
  /** Their screen time in seconds. */
  seconds: number;
  /** Tracks saying the number that are on screen with another one saying it: left for the coach to pick. */
  ambiguous: number;
}

/**
 * For the "Name by number" panel: each numbered player with tracks to name, most screen time first. Tracks
 * the coach rejected for the player ("Not them") are left out.
 */
export function numberSummary(
  players: ReadonlyArray<{ id: string; number?: string }>,
  tracks: readonly TrackEnds[],
  named: ReadonlySet<number>,
  rejected: ReadonlyMap<string, ReadonlySet<number>> = new Map(),
  rules: NumberRules = DEFAULT_NUMBER_RULES,
): NumberSummary[] {
  const out: NumberSummary[] = [];
  for (const p of players) {
    if (!p.number) continue;
    const no = rejected.get(p.id);
    const matches = numberMatches(p.number, tracks, named, rules).filter((m) => !no?.has(m.trackId));
    const sure = matches.filter((m) => !m.ambiguous);
    if (matches.length === 0) continue;
    out.push({
      playerId: p.id,
      number: p.number,
      tracks: sure.length,
      seconds: sure.reduce((s, m) => s + (m.lastT - m.firstT), 0),
      ambiguous: matches.length - sure.length,
    });
  }
  return out.sort((a, b) => b.seconds - a.seconds || a.number.localeCompare(b.number));
}

/** Whether any track of a run carries number reads (the panel is shown only then). */
export const hasNumbers = (tracks: readonly TrackEnds[]) => tracks.some((t) => t.jersey && Object.keys(t.jersey).length > 0);

/** A pasted roster line, "Name" or "Name #23": the name and the jersey number when one is given. */
export function parseRosterLine(line: string): { name: string; number?: string } {
  const m = /^(.*?)\s*#\s*(\d{1,2})\s*$/.exec(line.trim());
  if (m && m[1]) return { name: m[1].trim(), number: m[2]! };
  return { name: line.trim() };
}

/**
 * The numbers "Find all" weighs for one player: their own, and every number worn on their team (opponents
 * count among their own team only). Null when nobody on the team has a number.
 */
export function findNumbers(
  players: ReadonlyArray<{ id: string; team?: string; number?: string }>,
  playerId: string,
): { own: string | null; roster: ReadonlySet<string> } | null {
  const me = players.find((p) => p.id === playerId);
  if (!me) return null;
  const team = me.team ?? "";
  const roster = new Set(players.filter((p) => (p.team ?? "") === team && p.number).map((p) => p.number!));
  return roster.size ? { own: me.number ?? null, roster } : null;
}

/** A run's tracks with number reads added after import (`tracking_runs.jersey_votes`) in place of their own. */
export function withJersey(tracks: TrackEnds[], votes: Readonly<Record<string, Record<string, number>>>): TrackEnds[] {
  if (Object.keys(votes).length === 0) return tracks;
  return tracks.map((t) => {
    const v = votes[String(t.trackId)];
    return v ? { ...t, jersey: v } : t;
  });
}
