import type { Stroke } from "@/pen/strokes";

export const CLIP_TAGS = ["positive", "negative", "coaching"] as const;
export type ClipTag = (typeof CLIP_TAGS)[number];

export const TAG_LABELS: Record<ClipTag, string> = {
  positive: "Positive",
  negative: "Negative",
  coaching: "Coaching point",
};

export type ClipStatus = "pending" | "accepted";
export type ClipSource = "manual" | "voice" | "tracking";

export interface Player {
  id: string;
  slug: string;
  name: string;
}

/** A roster row as the coach sees it: with the email the player signs in with. */
export interface RosterEntry extends Player {
  email: string | null;
}

export interface Film {
  id: string;
  title: string;
  youtubeId: string;
  filmedOn: string;
  durationSec: number | null;
}

/** A name the agent heard but would not guess; the reviewer picks the player. */
export interface UnresolvedMention {
  mention: string;
  reason: "ambiguous" | "unknown";
  /** Roster ids worth offering first (empty for unknown names). */
  candidateIds: string[];
}

export interface Clip {
  id: string;
  filmId: string;
  startSec: number;
  endSec: number;
  tag: ClipTag;
  /** Shown to the players in the clip. */
  note: string;
  /** Coach-only. Empty in anything sent to a player (`clipForPlayer`). */
  coachNote: string;
  status: ClipStatus;
  source: ClipSource;
  transcript: string | null;
  unresolved: UnresolvedMention[];
  playerIds: string[];
  /** The coach's drawings, in the order drawn (`src/pen/strokes.ts`). */
  strokes: Stroke[];
  createdAt: string;
  updatedAt: string;
}

export interface ClipWithFilm extends Clip {
  film: Film;
}

export interface SummaryPoint {
  text: string;
  clipIds: string[];
}

export interface SummaryContent {
  strengths: SummaryPoint[];
  recurringIssues: SummaryPoint[];
  coachingPoints: SummaryPoint[];
}

export interface PlayerSummary {
  content: SummaryContent;
  model: string;
  clipCount: number;
  generatedAt: string;
  stale: boolean;
}
