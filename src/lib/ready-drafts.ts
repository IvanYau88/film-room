import type { Clip } from "./types";

/**
 * Drafts the coach can accept in one go: pending clips with no name left to settle (every name the voice
 * agent heard was matched, so accepting drops nothing the coach still has to answer).
 */
export function readyDrafts<C extends Pick<Clip, "status" | "unresolved">>(clips: readonly C[]): C[] {
  return clips.filter((c) => c.status === "pending" && c.unresolved.length === 0);
}
