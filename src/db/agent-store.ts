import type { AgentClip, AgentClipStore, ClipDraft } from "@/agent/types";
import type { Clip } from "@/lib/types";
import type { Repo } from "./repo";

const toAgentClip = (c: Clip): AgentClip => ({
  id: c.id,
  startSec: c.startSec,
  endSec: c.endSec,
  playerIds: c.playerIds,
  unresolved: c.unresolved,
  pending: c.status === "pending",
});

/** Backs the agent's clip port with the database. Drafts are stored as pending clips. */
export function createAgentStore(repo: Repo): AgentClipStore {
  return {
    async latestClip(filmId, opts) {
      const clip = await repo.latestClip(filmId, opts);
      return clip ? toAgentClip(clip) : null;
    },
    async createPending(filmId, draft: ClipDraft) {
      const clip = await repo.createClip(filmId, {
        startSec: draft.startSec,
        endSec: draft.endSec,
        tag: draft.tag,
        note: draft.note,
        transcript: draft.transcript,
        playerIds: draft.playerIds,
        unresolved: draft.unresolved,
        status: "pending",
        source: "voice",
      });
      return toAgentClip(clip);
    },
    async updateClip(id, patch) {
      const clip = await repo.updateClip(id, patch);
      if (!clip) throw new Error(`Clip ${id} no longer exists`);
      return toAgentClip(clip);
    },
    async deleteClip(id) {
      await repo.deleteClip(id);
    },
  };
}
