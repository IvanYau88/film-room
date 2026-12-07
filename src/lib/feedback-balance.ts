import type { ClipMix } from "./types";

/** From this many negative and coaching-point clips with no positive one, the Team page flags the player. */
export const UNBALANCED_FROM = 3;

/**
 * Whether a player's clips are all criticism: at least UNBALANCED_FROM negatives and coaching points and not one
 * positive clip. A nudge for the coach to catch them doing something right, never shown to players.
 */
export function needsPositive(mix: ClipMix | undefined): boolean {
  return !!mix && mix.positive === 0 && mix.negative + mix.coaching >= UNBALANCED_FROM;
}
