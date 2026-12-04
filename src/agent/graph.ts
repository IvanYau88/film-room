import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { draftRange, extendRange } from "@/lib/clip-range";
import { findExactMentions, matchName } from "@/lib/roster-match";
import type { LlmClient } from "@/llm";
import type { UnresolvedMention } from "@/lib/types";
import { clipDraftSchema } from "./schemas";
import { DRAFT_SYSTEM, draftPrompt } from "./prompts";
import { MIN_COMMENT_WORDS, extractCommands, segmentChunk } from "./segment";
import type {
  AgentClipStore,
  AgentEvent,
  AgentInput,
  ClipDraft,
  ResolvedSegment,
  Segment,
  TimedWord,
  VoiceCommand,
} from "./types";
import type { RosterEntry } from "@/lib/roster-match";

export interface AgentDeps {
  llm: LlmClient;
  clips: AgentClipStore;
}

const State = Annotation.Root({
  input: Annotation<AgentInput>(),
  commands: Annotation<VoiceCommand[]>(),
  chunks: Annotation<TimedWord[][]>(),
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

  for (const mention of mentions) {
    const match = matchName(mention, roster);
    if (match.status === "resolved" && match.kind === "exact") {
      playerIds.add(match.player.id);
    } else if (match.status === "resolved") {
      // A close name is a guess ("Bryan" when only Ryan is on the roster): offered to the reviewer, never applied.
      fuzzy.push({ heard: mention, playerId: match.player.id });
      unresolved.push({ mention, reason: "near", candidateIds: [match.player.id] });
    } else if (match.status === "ambiguous") {
      unresolved.push({ mention, reason: "ambiguous", candidateIds: match.candidates.map((c) => c.id) });
    } else {
      unresolved.push({ mention, reason: "unknown", candidateIds: [] });
    }
  }
  // Names spoken verbatim count even if the segmenter missed them.
  for (const player of findExactMentions(text, roster)) playerIds.add(player.id);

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
    const { commands, chunks } = extractCommands(state.input.words);
    const events: AgentEvent[] = [];
    const segments: Segment[] = [];

    const usable = chunks.filter((c) => {
      if (c.length >= MIN_COMMENT_WORDS) return true;
      events.push({ type: "ignored", reason: "too short to be a play comment", text: c.map((w) => w.text).join(" ") });
      return false;
    });
    const results = await Promise.all(usable.map((c) => segmentChunk(llm, c)));
    for (const r of results) {
      segments.push(...r.segments);
      if (r.usedFallback) {
        events.push({ type: "notice", message: "Could not split that into separate plays, so it was kept as one thought." });
      }
    }
    return { commands, chunks: usable, segments, events };
  };

  /** 2. Apply undo / longer / mark commands to the most recent clip. */
  const applyCommands = async (state: AgentState): Promise<Partial<AgentState>> => {
    const { filmId, durationSec, roster } = state.input;
    const events: AgentEvent[] = [];

    for (const command of state.commands) {
      if (command.type === "undo") {
        const target = await clips.latestClip(filmId, { voiceOnly: true });
        if (!target) {
          events.push({ type: "notice", message: "Nothing to undo." });
          continue;
        }
        if (!target.pending) {
          events.push({ type: "notice", message: ALREADY_ACCEPTED });
          continue;
        }
        await clips.deleteClip(target.id);
        events.push({ type: "undone", clipId: target.id });
        continue;
      }

      const target = await clips.latestClip(filmId);
      if (!target) {
        events.push({ type: "notice", message: "There is no clip yet for that command." });
        continue;
      }
      if (!target.pending) {
        events.push({ type: "notice", message: ALREADY_ACCEPTED });
        continue;
      }

      if (command.type === "longer") {
        const range = extendRange({ start: target.startSec, end: target.endSec }, durationSec, command.seconds);
        await clips.updateClip(target.id, { startSec: range.start, endSec: range.end });
        events.push({ type: "extended", clipId: target.id });
        continue;
      }

      const resolution = resolveMentions(command.names, "", roster);
      const playerIds = [...new Set([...target.playerIds, ...resolution.playerIds])];
      const known = new Set(target.unresolved.map((u) => u.mention.toLowerCase()));
      const unresolved = [...target.unresolved, ...resolution.unresolved.filter((u) => !known.has(u.mention.toLowerCase()))];
      await clips.updateClip(target.id, { playerIds, unresolved });
      events.push({
        type: "marked",
        clipId: target.id,
        playerIds: resolution.playerIds,
        unresolved: resolution.unresolved.map((u) => u.mention),
      });
    }
    return { events };
  };

  /** 3. Resolve spoken names against the roster. */
  const resolveNames = async (state: AgentState): Promise<Partial<AgentState>> => {
    const resolved = state.segments.map((seg) => ({
      ...seg,
      ...resolveMentions(seg.mentions, seg.text, state.input.roster),
    }));
    return { resolved };
  };

  /** 4. Draft a clip per thought: computed range, LLM tag and summary. */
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
            maxTokens: 512,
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

  /**
   * 5. Hold drafts for the reviewer. Nothing is accepted here: drafts are
   * saved as pending clips, and the graph ends until the reviewer confirms,
   * edits or dismisses them in the side list.
   */
  const awaitReview = async (state: AgentState): Promise<Partial<AgentState>> => {
    const events: AgentEvent[] = [];
    for (const draft of state.drafts) {
      const clip = await clips.createPending(state.input.filmId, draft);
      events.push({ type: "drafted", clipId: clip.id, summary: draft.note });
    }
    return { events };
  };

  return new StateGraph(State)
    .addNode("segment", segment)
    .addNode("applyCommands", applyCommands)
    .addNode("resolveNames", resolveNames)
    .addNode("draftClips", draftClips)
    .addNode("awaitReview", awaitReview)
    .addEdge(START, "segment")
    .addEdge("segment", "applyCommands")
    .addConditionalEdges("applyCommands", (s) => (s.segments.length > 0 ? "resolveNames" : END), {
      resolveNames: "resolveNames",
      [END]: END,
    })
    .addEdge("resolveNames", "draftClips")
    .addEdge("draftClips", "awaitReview")
    .addEdge("awaitReview", END)
    .compile();
}

export async function runAgentTurn(deps: AgentDeps, input: AgentInput): Promise<AgentEvent[]> {
  const graph = buildAgentGraph(deps);
  const final = await graph.invoke({ input });
  return final.events ?? [];
}
