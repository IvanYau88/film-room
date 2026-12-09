import type { AppearanceLinks } from "./schema";
import type { FindCandidate } from "./find";
import type { Box, Suggestion, TrackEnds, TrackLabel } from "./labels";
import type { LookEval } from "./look-metric";
import type { OffFieldReason } from "./schema";

/** What the review screen knows about a film's tracking run (coach-only). */
export interface TrackingRunInfo {
  id: string;
  jobId: string;
  sourceName: string;
  /** youtube_t = file_t + offset. */
  youtubeOffsetSec: number;
  width: number;
  height: number;
  processFps: number;
  durationSec: number;
  sceneCuts: number[];
  /** File time of the first and last tracked box: a run may cover part of the video. */
  trackedSpan: [number, number];
  trackCount: number;
  /** Tracks the tracker tagged as off the field (they started hidden; the coach may have restored some). */
  offFieldTracks: number;
  /**
   * Track ids that are hidden: the coach marked them "Not a player", or the tracker tagged them as off the field
   * and the coach has not restored them. Never drawn, never used by suggestions, throws or Follow.
   */
  hiddenTracks: number[];
  /** Tracks marked as the other team: shown, never offered a name (`opponentTracks` in the schema). */
  opponentTracks: number[];
  /** Disc flights the tracker found (0 when the job did not look for the disc). */
  throwCount: number;
  /** The job looked for the disc (its result has a disc section), whether or not it found any flights. */
  discTracked: boolean;
  /** The run recorded camera motion, so a field anchor carries through a moving shot (`field.ts`). */
  cameraMotion: boolean;
  /** How the run's tracks were read for looks (`pipeline.appearance.method`), or null when they were not. */
  appearanceMethod: string | null;
  /** The look model's own link numbers (`pipeline.appearance.links`), when it carries them; see `linkParamsFor`. */
  appearanceLinks?: AppearanceLinks | null;
  importedAt: string;
  /**
   * Only on the answer to an import that replaced another tracking of the film: the coach's names moved over
   * by where the boxes overlap (`carryNames`), and how many could not be placed.
   */
  carriedNames?: { carried: number; unmatched: number };
}

/** The part of `TrackingRunInfo` read from the run's tracks and header (`tracking_runs.summary`). */
export type RunSummary = Pick<
  TrackingRunInfo,
  "trackedSpan" | "trackCount" | "offFieldTracks" | "throwCount" | "discTracked" | "cameraMotion" | "appearanceMethod" | "appearanceLinks"
>;

/** A track that is hidden, for the Show hidden list. Times are YouTube time. */
export interface HiddenTrack {
  trackId: number;
  /** "coach": marked "Not a player" by hand; otherwise why the tracker tagged it as off the field. */
  reason: OffFieldReason | "coach";
  startSec: number;
  endSec: number;
}

/** One tracked box at one moment, as the overlay draws it. Times are YouTube time. */
export interface OverlayBox {
  trackId: number;
  box: Box;
  interp: boolean;
  /** Labelled player at this moment, if any. */
  playerId: string | null;
  /** Suggested player when the track is unlabelled and looks like a broken labelled one. */
  suggestion: Suggestion | null;
  team: TrackEnds["team"];
  /** Marked as the other team: never offered a name. */
  opponent: boolean;
  /** Off the field at this moment (sideline, bench: `in-play.ts`); drawn only when the coach asks for them. */
  offField?: boolean;
  /** The person's outline, relative to the box (`outline.ts`); only when outlines were asked for. */
  outline?: string;
  /** Between two frames (`boxesAt`): the next frame's outline and how far along to it the shape is. */
  outlineTo?: string;
  outlineK?: number;
}

export interface OverlayFrame {
  /** YouTube time of the frame. */
  t: number;
  boxes: OverlayBox[];
}

export interface TrackSpan {
  trackId: number;
  /** YouTube time. */
  firstT: number;
  lastT: number;
}

/** A "Find all of <name>" list (coach-only). Times are YouTube time. */
export interface FindList {
  runId: string;
  playerId: string;
  /** Tracks already named as the player. */
  namedTracks: number;
  /** None of the player's named tracks says how they look, so only tracks right after them can be found. */
  noLook: boolean;
  candidates: FindCandidate[];
  /**
   * How well looks pick the right player on this film's names, shot by shot (`look-metric.ts`): the
   * worker's comparison, the one learned from the names, and whether the learned one is in use.
   */
  lookCheck?: { baseline: LookEval | null; learned: LookEval | null; used: boolean };
}

export type { Box, FindCandidate, LookEval, Suggestion, TrackEnds, TrackLabel };

/** The statuses a request is worked in: the helper reports these three, and a request is queued before it. */
export const HELPER_STAGES = ["downloading", "tracking", "uploading"] as const;
/**
 * What a helper request does: "track" tracks the film (Track this film), "field" proposes field anchors for
 * the film's flights from the coach's own anchors (Fill in this film, `tracker/.../venue.py`).
 */
export const TRACKING_REQUEST_KINDS = ["track", "field"] as const;
export type TrackingRequestKind = (typeof TRACKING_REQUEST_KINDS)[number];
export type HelperStage = (typeof HELPER_STAGES)[number];

/** A film has at most one request in these statuses. */
export const TRACKING_REQUEST_ACTIVE = ["queued", ...HELPER_STAGES] as const;
export const TRACKING_REQUEST_STATUSES = [...TRACKING_REQUEST_ACTIVE, "ready", "failed", "cancelled"] as const;
export type TrackingRequestStatus = (typeof TRACKING_REQUEST_STATUSES)[number];

export const isRequestActive = (status: TrackingRequestStatus) => (TRACKING_REQUEST_ACTIVE as readonly string[]).includes(status);

/** A "Track this film" request as the review screen shows it (coach-only). */
export interface TrackingRequestInfo {
  id: string;
  kind: TrackingRequestKind;
  status: TrackingRequestStatus;
  /** The request tracks the disc too, so the film's throws fill in. */
  includeThrows: boolean;
  /** 0 to 1 within the current stage, or null. */
  progress: number | null;
  /** A short note from the helper ("waiting for the graphics card"). */
  message: string | null;
  /** Why it failed. */
  error: string | null;
  /** Active, claimed by a helper that has gone quiet for a while: probably off. Another helper start takes it over. */
  stalled: boolean;
  createdAt: string;
  finishedAt: string | null;
}

/** A film's latest request, and whether the helper has called the site lately. */
export interface TrackingRequestState {
  request: TrackingRequestInfo | null;
  /** The tracking helper called the site within the last minute or so. */
  helperOnline: boolean;
}

/** What the helper gets when it claims a request. */
export interface HelperClaim {
  id: string;
  /** Sent back as `X-Helper-Claim` on every call about this request. */
  claim: string;
  filmId: string;
  youtubeId: string;
  /** The film already has a run (a "Track again"), which stays as it is unless this request delivers. */
  hasRun: boolean;
  /** Track the disc too: the helper runs the job with `disc.enabled=true`. */
  includeThrows: boolean;
  /** "track" unless the helper said it can do more (`kinds` in the claim body). */
  kind: TrackingRequestKind;
  /** For a "field" request: what venue matching needs, all in YouTube time (the helper works on that copy). */
  field?: FieldJob;
}

/** A "Fill in this film" job: the coach's accepted anchors, and where the film's shots start and end. */
export interface FieldJob {
  anchors: {
    id: string;
    /** YouTube seconds. */
    t: number;
    field: string;
    size: { length: number; width: number } | null;
    length: number;
    width: number;
    /** Frame (normalized) to field, metres. */
    homography: number[];
  }[];
  /** YouTube seconds of the tracked stretch, and of the scene cuts inside it. */
  start: number;
  end: number;
  sceneCuts: number[];
}
