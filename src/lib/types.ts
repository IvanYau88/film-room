export const CLIP_TAGS = ["positive", "negative", "coaching"] as const;
export type ClipTag = (typeof CLIP_TAGS)[number];

export const TAG_LABELS: Record<ClipTag, string> = {
  positive: "Positive",
  negative: "Negative",
  coaching: "Coaching point",
};

export type ClipStatus = "pending" | "accepted";

/** A player's accepted clips by kind, and the date of the latest film they have one in (Team page). */
export interface ClipMix {
  total: number;
  positive: number;
  negative: number;
  coaching: number;
  lastFilmedOn: string | null;
}
export type ClipSource = "manual" | "voice" | "tracking";

export interface Player {
  id: string;
  slug: string;
  name: string;
  /** Another team's name, for an opponent; missing for our own players. */
  team?: string;
  /** Jersey number, when the coach set one. */
  number?: string;
}

/** A team member's sign-in account as the coach sees it on the Team page. */
/** A key the coach made for a tracking helper (Team page). The key itself is shown once and never stored. */
export interface HelperKeyInfo {
  id: string;
  name: string;
  createdAt: string;
  /** Last call a helper made with it; null if never used. */
  lastSeenAt: string | null;
}

export interface TeamAccount {
  id: string;
  username: string;
  role: "coach" | "player";
  /** A coach who also runs the tracking (`accounts.admin`). */
  admin: boolean;
  /** The roster player a player account is linked to; null until the coach links it. */
  player: { id: string; name: string } | null;
  createdAt: string;
}

export interface Film {
  id: string;
  title: string;
  youtubeId: string;
  filmedOn: string;
  durationSec: number | null;
  /** The teams playing ("" is ours), when set; missing means our team only. */
  teams?: string[];
}

/** A name the agent heard but would not guess; the reviewer picks the player. */
export interface UnresolvedMention {
  mention: string;
  /** "near": not on the roster as said, but close to one name (heard "Bryan", roster has Ryan); never applied unasked. */
  reason: "ambiguous" | "unknown" | "near";
  /** Roster ids worth offering first (empty for unknown names; the close name for "near"). */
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
