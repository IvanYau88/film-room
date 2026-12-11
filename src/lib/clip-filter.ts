import type { Clip, ClipTag } from "./types";

/** What the review screen's saved clips are narrowed to: one kind and/or one player; null for any. */
export interface ClipFilter {
  tag: ClipTag | null;
  playerId: string | null;
}

export const NO_FILTER: ClipFilter = { tag: null, playerId: null };

export function filterClips<C extends Pick<Clip, "tag" | "playerIds">>(
  clips: readonly C[],
  f: ClipFilter,
): C[] {
  return clips.filter(
    (c) =>
      (!f.tag || c.tag === f.tag) &&
      (!f.playerId || c.playerIds.includes(f.playerId)),
  );
}
