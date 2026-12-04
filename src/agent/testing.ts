import type { GenerateRequest, LlmClient } from "@/llm";
import type { AgentClip, AgentClipStore, ClipDraft, TimedWord } from "./types";

/** Words at one-second spacing starting at `start`, from plain text. */
export function words(text: string, start = 0, step = 1): TimedWord[] {
  return text
    .split(/\s+/)
    .filter(Boolean)
    .map((t, i) => ({ text: t, start: start + i * step, end: start + i * step + step * 0.9 }));
}

export type LlmHandler = (request: GenerateRequest<unknown>) => unknown;

/** A mocked LLM: each task is answered by a handler; throw to simulate failure. */
export function fakeLlm(handlers: Record<string, LlmHandler>): LlmClient & { calls: string[] } {
  const calls: string[] = [];
  return {
    model: "fake",
    calls,
    async generate<T>(request: GenerateRequest<T>): Promise<T> {
      calls.push(request.task);
      const handler = handlers[request.task];
      if (!handler) throw new Error(`no fake handler for ${request.task}`);
      return request.schema.parse(handler(request as GenerateRequest<unknown>));
    },
  };
}

export class MemoryClipStore implements AgentClipStore {
  clips: Array<AgentClip & { filmId: string; voice: boolean; draft?: ClipDraft }> = [];
  private n = 0;

  seed(filmId: string, clip: Partial<AgentClip> & { voice?: boolean }): AgentClip {
    // Drafts unless said otherwise, like the clips the agent makes.
    const stored = {
      id: clip.id ?? `c${++this.n}`,
      filmId,
      startSec: clip.startSec ?? 0,
      endSec: clip.endSec ?? 10,
      playerIds: clip.playerIds ?? [],
      unresolved: clip.unresolved ?? [],
      voice: clip.voice ?? false,
      pending: clip.pending ?? true,
    };
    this.clips.push(stored);
    return stored;
  }

  async latestClip(filmId: string, opts?: { voiceOnly?: boolean }) {
    const pool = this.clips.filter((c) => c.filmId === filmId && (!opts?.voiceOnly || c.voice));
    return pool[pool.length - 1] ?? null;
  }

  async createPending(filmId: string, draft: ClipDraft) {
    const stored = this.seed(filmId, {
      startSec: draft.startSec,
      endSec: draft.endSec,
      playerIds: draft.playerIds,
      unresolved: draft.unresolved,
      voice: true,
    });
    this.clips[this.clips.length - 1]!.draft = draft;
    return stored;
  }

  async updateClip(id: string, patch: Partial<AgentClip>) {
    const clip = this.clips.find((c) => c.id === id);
    if (!clip) throw new Error("missing clip");
    Object.assign(clip, patch);
    return clip;
  }

  async deleteClip(id: string) {
    this.clips = this.clips.filter((c) => c.id !== id);
  }
}
