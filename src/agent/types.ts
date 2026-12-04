import type { ClipTag, UnresolvedMention } from "@/lib/types";
import type { RosterEntry } from "@/lib/roster-match";

/** A transcribed word placed on the video clock (seconds of video time). */
export interface TimedWord {
  text: string;
  start: number;
  end: number;
}

export type VoiceCommand =
  | { type: "undo" }
  | { type: "longer"; seconds?: number }
  | { type: "mark"; names: string[] };

/** One thought about one play, cut from the reviewer's speech. */
export interface Segment {
  text: string;
  start: number;
  end: number;
  /** Person names the segmenter heard, as spoken. */
  mentions: string[];
}

export interface ResolvedSegment extends Segment {
  playerIds: string[];
  unresolved: UnresolvedMention[];
  /** "heard X, matched Y" notes for fuzzy matches the reviewer should see. */
  fuzzy: Array<{ heard: string; playerId: string }>;
}

export interface ClipDraft {
  startSec: number;
  endSec: number;
  tag: ClipTag;
  note: string;
  transcript: string;
  playerIds: string[];
  unresolved: UnresolvedMention[];
}

/** The clip fields the agent needs to read and write; implemented over the database. */
export interface AgentClip {
  id: string;
  startSec: number;
  endSec: number;
  playerIds: string[];
  unresolved: UnresolvedMention[];
  /** Still a draft. Voice commands only ever change or remove drafts: an accepted clip may be on a player's page. */
  pending: boolean;
}

export interface AgentClipStore {
  /** Most recent clip on this film, optionally only ones the voice agent made. */
  latestClip(filmId: string, opts?: { voiceOnly?: boolean }): Promise<AgentClip | null>;
  createPending(filmId: string, draft: ClipDraft): Promise<AgentClip>;
  updateClip(
    id: string,
    patch: Partial<Pick<AgentClip, "startSec" | "endSec" | "playerIds" | "unresolved">>,
  ): Promise<AgentClip>;
  deleteClip(id: string): Promise<void>;
}

export type AgentEvent =
  | { type: "drafted"; clipId: string; summary: string }
  | { type: "undone"; clipId: string }
  | { type: "extended"; clipId: string }
  | { type: "marked"; clipId: string; playerIds: string[]; unresolved: string[] }
  | { type: "ignored"; reason: string; text: string }
  | { type: "notice"; message: string };

export interface AgentInput {
  filmId: string;
  durationSec: number | null;
  roster: RosterEntry[];
  words: TimedWord[];
}
