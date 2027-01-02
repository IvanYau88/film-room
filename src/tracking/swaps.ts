/**
 * Likely swaps: crossings where the tracker probably handed each player's ID to the other (`swap_checks`, written
 * by `tracker reid` from looks learned from the coach's names), and the coach's names still run straight
 * through, so after the crossing each name sits on the wrong player. Each is for the coach to check and fix in
 * one click ("Swap names"); nothing here renames anyone.
 */
import { labelAt, type TrackLabel } from "./labels";

export interface SwapCheck {
  a: number;
  b: number;
  start_t: number;
  end_t: number;
  ratio: number;
}

export interface LikelySwap {
  a: number;
  b: number;
  /** Who each track is named as after the crossing (the names to swap), if anyone. */
  playerA: string | null;
  playerB: string | null;
  /** File time: the crossing, and where to check (the two apart again). */
  startT: number;
  endT: number;
  checkT: number;
  /** Swapped pairing over kept pairing by looks: the lower, the surer. */
  ratio: number;
}

/** Seconds after the crossing to check (the boxes apart), and before it to read who each track was. */
const AFTER_SEC = 0.5;
const BEFORE_SEC = 0.3;
/**
 * The panel swaps names exactly at the check moment, so there one name ends and the next starts, give or take the
 * rounding of the trip to YouTube time and back: who is named after it is read just past it.
 */
const PAST_SEC = 1e-6;

/** The swap checks the names do not already answer, surest first. */
export function likelySwaps(checks: readonly SwapCheck[], labels: TrackLabel[], hidden: ReadonlySet<number> = new Set()): LikelySwap[] {
  const out: LikelySwap[] = [];
  for (const c of checks) {
    if (hidden.has(c.a) || hidden.has(c.b)) continue;
    const checkT = c.end_t + AFTER_SEC;
    const was = (t: number) => labelAt(labels, t, c.start_t - BEFORE_SEC)?.playerId ?? null;
    const now = (t: number) => labelAt(labels, t, checkT + PAST_SEC)?.playerId ?? null;
    const [beforeA, beforeB, afterA, afterB] = [was(c.a), was(c.b), now(c.a), now(c.b)];
    if (!afterA && !afterB) continue; // nothing named to swap
    // A name that changed at the crossing: the coach already fixed it.
    if ((afterA && afterA !== beforeA) || (afterB && afterB !== beforeB)) continue;
    out.push({ a: c.a, b: c.b, playerA: afterA, playerB: afterB, startT: c.start_t, endT: c.end_t, checkT, ratio: c.ratio });
  }
  return out.sort((x, y) => x.ratio - y.ratio);
}

/** The swap checks in a stored run header, if `tracker reid` wrote any. */
export function swapChecksOf(header: Record<string, unknown>): SwapCheck[] {
  const checks = header.swap_checks;
  return Array.isArray(checks) ? (checks as SwapCheck[]) : [];
}
