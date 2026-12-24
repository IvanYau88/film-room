import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { draftRange, extendRange } from "@/lib/clip-range";
import { findExactMentions, matchName, normalizeName } from "@/lib/roster-match";
import type { LlmClient } from "@/llm";
import type { UnresolvedMention } from "@/lib/types";
import { clipDraftSchema } from "./schemas";
import { DRAFT_SYSTEM, draftPrompt } from "./prompts";
import { MIN_COMMENT_WORDS, joinWords, segmentChunk, splitSpeech } from "./segment";
import type {
  AgentClipStore,
  AgentEvent,
  AgentInput,
  ClipDraft,
  ResolvedSegment,
  Segment,
  VoiceCommand,
} from "./types";
import type { RosterEntry } from "@/lib/roster-match";

export interface AgentDeps {
  llm: LlmClient;
  clips: AgentClipStore;
}

/** What was said, in order: a command, or a comment and how many clips it became. */
type Spoken = VoiceCommand | { type: "comment"; clips: number };

const State = Annotation.Root({
  input: Annotation<AgentInput>(),
  spoken: Annotation<Spoken[]>(),
  segments: Annotation<Segment[]>(),
  resolved: Annotation<ResolvedSegment[]>(),
  drafts: Annotation<ClipDraft[]>(),
  events: Annotation<AgentEvent[]>({ reducer: (a, b) => a.concat(b), default: () => [] }),
});

type AgentState = typeof State.State;

/** Turn spoken names into roster ids. Anything not clearly one player is surfaced, never guessed. */
export function resolveMentions(
  mentions: string[],
  text: string,
  roster: RosterEntry[],
): Pick<ResolvedSegment, "playerIds" | "unresolved" | "fuzzy"> {
  const playerIds = new Set<string>();
  const unresolved: UnresolvedMention[] = [];
  const fuzzy: ResolvedSegment["fuzzy"] = [];

  // Names spoken verbatim count even if the segmenter missed them.
  const spoken = new Map<string, string>();
  for (const name of [...mentions, ...findExactMentions(text, roster).map((p) => p.name)]) {
    const key = normalizeName(name) || name;
    if (!spoken.has(key)) spoken.set(key, name);
  }
  for (const mention of spoken.values()) {
    const match = matchName(mention, roster);
    if (match.status === "resolved" && match.kind === "exact") {
      playerIds.add(match.player.id);
    } else if (match.status === "resolved") {
      // A close name is a guess ("Tory" when only Rory is on the roster): offered to the reviewer, never applied.
      fuzzy.push({ heard: mention, playerId: match.player.id });
      unresolved.push({ mention, reason: "near", candidateIds: [match.player.id] });
    } else if (match.status === "ambiguous") {
      unresolved.push({ mention, reason: "ambiguous", candidateIds: match.candidates.map((c) => c.id) });
    } else {
      unresolved.push({ mention, reason: "unknown", candidateIds: [] });
    }
  }
  return { playerIds: [...playerIds], unresolved, fuzzy };
}

/**
 * Voice commands act on the latest clip only while it is a draft. An accepted clip may already be on a player's
 * page, and a stray "undo that" in commentary, or a command spoken days later, must not delete or change it.
 */
const ALREADY_ACCEPTED = "The last clip is already accepted, so voice commands leave it alone. Change it on its card.";

export function buildAgentGraph({ llm, clips }: AgentDeps) {
  /** 1. Split the speech into voice commands and per-play thoughts. */
  const segment = async (state: AgentState): Promise<Partial<AgentState>> => {
    const parts = splitSpeech(state.input.words);
    const results = await Promise.all(
      parts.map((part) => (Array.isArray(part) && part.length >= MIN_COMMENT_WORDS ? segmentChunk(llm, part) : null)),
    );
    const spoken: Spoken[] = [];
    const segments: Segment[] = [];
    const events: AgentEvent[] = [];
    for (const [i, part] of parts.entries()) {
      const result = results[i];
      if (!Array.isArray(part)) spoken.push(part);
      else if (!result) events.push({ type: "ignored", reason: "too short to be a play comment", text: joinWords(part) });
      else {
        spoken.push({ type: "comment", clips: result.segments.length });
        segments.push(...result.segments);
        if (result.usedFallback) {
          events.push({ type: "notice", message: "Could not split that into separate plays, so it was kept as one thought." });
        }
      }
    }
    return { spoken, segments, events };
  };

  /** 2. Resolve spoken names against the roster. */
  const resolveNames = async (state: AgentState): Promise<Partial<AgentState>> => {
    const resolved = state.segments.map((seg) => ({
      ...seg,
      ...resolveMentions(seg.mentions, seg.text, state.input.roster),
    }));
    return { resolved };
  };

  /** 3. Draft a clip per thought: computed range, LLM tag and summary. */
  const draftClips = async (state: AgentState): Promise<Partial<AgentState>> => {
    const { durationSec, roster } = state.input;
    const events: AgentEvent[] = [];
    const drafts = await Promise.all(
      state.resolved.map(async (seg): Promise<ClipDraft> => {
        const names = seg.playerIds.map((id) => roster.find((p) => p.id === id)?.name).filter((n): n is string => !!n);
        const range = draftRange(seg.start, seg.end, durationSec);
        let tag: ClipDraft["tag"] = "coaching";
        let note = seg.text;
        try {
          const out = await llm.generate({
            task: "clip_draft",
            system: DRAFT_SYSTEM,
            prompt: draftPrompt(seg.text, names),
            schema: clipDraftSchema,
          });
          tag = out.tag;
          note = out.summary.trim() || seg.text;
        } catch {
          events.push({ type: "notice", message: "Could not summarise a comment, so its words were kept as the note." });
        }
        return {
          startSec: range.start,
          endSec: range.end,
          tag,
          note,
          transcript: seg.text,
          playerIds: seg.playerIds,
          unresolved: seg.unresolved,
        };
      }),
    );
    return { drafts, events };
  };

  /** Undo / longer / mark, on the most recent clip. */
  const applyCommand = async (command: VoiceCommand, { filmId, durationSec, roster }: AgentInput): Promise<AgentEvent> => {
    const target = await clips.latestClip(filmId, command.type === "undo" ? { voiceOnly: true } : undefined);
    if (!target) return { type: "notice", message: command.type === "undo" ? "Nothing to undo." : "There is no clip yet for that command." };
    if (!target.pending) return { type: "notice", message: ALREADY_ACCEPTED };

    if (command.type === "undo") {
      await clips.deleteClip(target.id);
      return { type: "undone", clipId: target.id };
    }
    if (command.type === "longer") {
      const range = extendRange({ start: target.startSec, end: target.endSec }, durationSec, command.seconds);
      await clips.updateClip(target.id, { startSec: range.start, endSec: range.end });
      return { type: "extended", clipId: target.id };
    }
    const resolution = resolveMentions(command.names, "", roster);
    const playerIds = [...new Set([...target.playerIds, ...resolution.playerIds])];
    const known = new Set(target.unresolved.map((u) => u.mention.toLowerCase()));
    const unresolved = [...target.unresolved, ...resolution.unresolved.filter((u) => !known.has(u.mention.toLowerCase()))];
    await clips.updateClip(target.id, { playerIds, unresolved });
    return { type: "marked", clipId: target.id, playerIds: resolution.playerIds, unresolved: resolution.unresolved.map((u) => u.mention) };
  };

  /**
   * 4. Save the drafts and run the commands in the order they were spoken, so "undo that" right after a comment
   * means that comment's clip. Nothing is accepted here: drafts are saved as pending clips, and the graph ends
   * until the reviewer confirms, edits or dismisses them in the side list.
   */
  const saveInOrder = async (state: AgentState): Promise<Partial<AgentState>> => {
    const events: AgentEvent[] = [];
    let saved = 0;
    for (const step of state.spoken) {
      if (step.type !== "comment") {
        events.push(await applyCommand(step, state.input));
        continue;
      }
      const drafts = state.drafts.slice(saved, saved + step.clips);
      saved += step.clips;
      for (const draft of drafts) {
        const clip = await clips.createPending(state.input.filmId, draft);
        events.push({ type: "drafted", clipId: clip.id, summary: draft.note });
      }
    }
    return { events };
  };

  return new StateGraph(State)
    .addNode("segment", segment)
    .addNode("resolveNames", resolveNames)
    .addNode("draftClips", draftClips)
    .addNode("saveInOrder", saveInOrder)
    .addEdge(START, "segment")
    .addEdge("segment", "resolveNames")
    .addEdge("resolveNames", "draftClips")
    .addEdge("draftClips", "saveInOrder")
    .addEdge("saveInOrder", END)
    .compile();
}

export async function runAgentTurn(deps: AgentDeps, input: AgentInput): Promise<AgentEvent[]> {
  const graph = buildAgentGraph(deps);
  const final = await graph.invoke({ input });
  return final.events ?? [];
}
