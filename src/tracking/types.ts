import type { Box, Suggestion, TrackEnds, TrackLabel } from "./labels";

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
  trackCount: number;
  /** Disc flights the tracker found (0 when the job did not look for the disc). */
  throwCount: number;
  importedAt: string;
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

export type { Box, Suggestion, TrackEnds, TrackLabel };
