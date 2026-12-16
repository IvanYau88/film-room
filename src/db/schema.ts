import { sql } from "drizzle-orm";
import type { RunSummary, TrackingRequestKind } from "@/tracking/types";
import {
  boolean,
  check,
  customType,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { SummaryContent, UnresolvedMention } from "@/lib/types";
import type { SectionKind } from "@/lib/sections";
import type { GoalSource, GoalVerdict } from "@/lib/goals";
import { PEN_TOOLS, type PenColor, type StrokePoint } from "@/pen/strokes";
import type { AnchorPoint, FieldId, Mat3, PitchSize, VenueMatch } from "@/tracking/field";
import type { RunTimeline } from "@/tracking/field-cache";
import type { AnchorTrace } from "@/tracking/field-fit";
import type { TrackEnds } from "@/tracking/labels";
import type { LogGame, PointSpan } from "@/tracking/stat-log";
import { TRACKING_REQUEST_STATUSES } from "@/tracking/types";

export const clipTagEnum = pgEnum("clip_tag", ["positive", "negative", "coaching"]);
export const clipStatusEnum = pgEnum("clip_status", ["pending", "accepted"]);
export const clipSourceEnum = pgEnum("clip_source", ["manual", "voice", "tracking"]);

export const players = pgTable(
  "players",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Stable once created so shared player URLs survive renames.
    slug: text("slug").notNull().unique(),
    name: text("name").notNull(),
    /**
     * The team the player is on: "" for our own team, otherwise another team's name (an opponent whose film
     * the coach names). Only our own players appear on the Team page, get accounts or see anything.
     */
    team: text("team").notNull().default(""),
    /** Jersey number, one or two digits ("00" as written), for suggesting names from numbers read on film. */
    number: text("number"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("players_team_name_lower_idx").on(t.team, sql`lower(${t.name})`)],
).enableRLS();

export const films = pgTable("films", {
  id: uuid("id").primaryKey().defaultRandom(),
  title: text("title").notNull(),
  youtubeId: text("youtube_id").notNull(),
  filmedOn: date("filmed_on", { mode: "string" }).notNull(),
  durationSec: doublePrecision("duration_sec"),
  /** The teams playing in the film ("" is our own team); empty means our team only. Decides who is offered for naming. */
  teams: jsonb("teams").$type<string[]>().notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}).enableRLS();

/** Practice sections the coach labels on a film, in YouTube seconds (`src/lib/sections.ts`). Coach-only. */
export const filmSections = pgTable(
  "film_sections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    filmId: uuid("film_id")
      .notNull()
      .references(() => films.id, { onDelete: "cascade" }),
    startSec: doublePrecision("start_sec").notNull(),
    endSec: doublePrecision("end_sec").notNull(),
    kind: text("kind").$type<SectionKind>().notNull(),
  },
  (t) => [index("film_sections_film_idx").on(t.filmId, t.startSec)],
).enableRLS();

/** Goals the coach marked on a film, and stretches they said held none, in YouTube seconds (`src/lib/goals.ts`). Coach-only. */
export const filmGoals = pgTable(
  "film_goals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    filmId: uuid("film_id")
      .notNull()
      .references(() => films.id, { onDelete: "cascade" }),
    atSec: doublePrecision("at_sec").notNull(),
    verdict: text("verdict").$type<GoalVerdict>().notNull(),
    source: text("source").$type<GoalSource>().notNull(),
    // A player taken off the roster leaves the goal standing: it still counts in the score.
    scorerId: uuid("scorer_id").references(() => players.id, { onDelete: "set null" }),
    assistId: uuid("assist_id").references(() => players.id, { onDelete: "set null" }),
    /** The team that scored ("" for our own), on film with two teams; null in practice. */
    team: text("team"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("film_goals_film_idx").on(t.filmId, t.atSec)],
).enableRLS();

/**
 * A game's stat log from UltiAnalytics, lined up with the film (README "Stat log", `src/tracking/stat-log.ts`):
 * the parsed game, the admin's roster player for each name in it, and where each point is on the film (YouTube
 * time, so it outlives a new tracking run). One per film.
 */
export const filmStatLogs = pgTable("film_stat_logs", {
  filmId: uuid("film_id")
    .primaryKey()
    .references(() => films.id, { onDelete: "cascade" }),
  game: jsonb("game").$type<LogGame>().notNull(),
  team: text("team").notNull().default(""),
  names: jsonb("names").$type<Record<string, string | null>>().notNull(),
  spans: jsonb("spans").$type<PointSpan[]>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}).enableRLS();

/** Admin-reviewed game events live on the film, independent of a replacement tracking run. */
export const filmAnalytics = pgTable("film_analytics", {
  filmId: uuid("film_id").primaryKey().references(() => films.id, { onDelete: "cascade" }),
  revision: integer("revision").notNull(),
  review: jsonb("review").$type<import("@/tracking/analytics").Review>().notNull(),
}).enableRLS();

/**
 * Frames the coach checked for training the person detector: every person in the frame boxed, the tracker's
 * misses added and its false boxes removed. In YouTube time (`t`, the tracking frame's time), so they belong to
 * the film's video and outlive any one tracking run. Boxes are [x, y, w, h], normalized 0 to 1.
 */
export const detectorChecks = pgTable(
  "detector_checks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    filmId: uuid("film_id")
      .notNull()
      .references(() => films.id, { onDelete: "cascade" }),
    t: doublePrecision("t").notNull(),
    boxes: jsonb("boxes").$type<[number, number, number, number][]>().notNull(),
    /** Boxes the coach could not tell were people (too far, too dark): training learns nothing there. */
    unsure: jsonb("unsure").$type<[number, number, number, number][]>().notNull().default([]),
    /** How many of the boxes the coach added (the tracker missed them) and removed (not a person). */
    added: integer("added").notNull().default(0),
    removed: integer("removed").notNull().default(0),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("detector_checks_film_t_idx").on(t.filmId, t.t)],
).enableRLS();

export const clips = pgTable(
  "clips",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    filmId: uuid("film_id")
      .notNull()
      .references(() => films.id, { onDelete: "cascade" }),
    startSec: doublePrecision("start_sec").notNull(),
    endSec: doublePrecision("end_sec").notNull(),
    tag: clipTagEnum("tag").notNull(),
    /** Shown to the players in the clip. */
    note: text("note").notNull().default(""),
    /** Coach-only: never sent to a player, never given to the summary. */
    coachNote: text("coach_note").notNull().default(""),
    status: clipStatusEnum("status").notNull().default("accepted"),
    source: clipSourceEnum("source").notNull().default("manual"),
    transcript: text("transcript"),
    unresolved: jsonb("unresolved").$type<UnresolvedMention[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("clips_film_start_idx").on(t.filmId, t.startSec)],
).enableRLS();

export const clipPlayers = pgTable(
  "clip_players",
  {
    clipId: uuid("clip_id")
      .notNull()
      .references(() => clips.id, { onDelete: "cascade" }),
    playerId: uuid("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.clipId, t.playerId] }), index("clip_players_player_idx").on(t.playerId)],
).enableRLS();

export const strokeToolEnum = pgEnum("stroke_tool", PEN_TOOLS);

/**
 * The coach's drawings on a clip (`src/pen/strokes.ts`), one row per stroke, in the order drawn. A player
 * sees them on their own accepted clips; only the coach adds or removes them.
 */
export const clipStrokes = pgTable(
  "clip_strokes",
  {
    /** Made by the browser that drew the stroke, so a retried save stores it once. */
    id: uuid("id").primaryKey(),
    clipId: uuid("clip_id")
      .notNull()
      .references(() => clips.id, { onDelete: "cascade" }),
    tool: strokeToolEnum("tool").notNull(),
    color: text("color").$type<PenColor>().notNull(),
    /** Video time of the first point. */
    atSec: doublePrecision("at_sec").notNull(),
    /** Drawn on a paused frame. */
    frozen: boolean("frozen").notNull(),
    points: jsonb("points").$type<StrokePoint[]>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("clip_strokes_clip_idx").on(t.clipId, t.createdAt)],
).enableRLS();

export const playerSummaries = pgTable("player_summaries", {
  playerId: uuid("player_id")
    .primaryKey()
    .references(() => players.id, { onDelete: "cascade" }),
  content: jsonb("content").$type<SummaryContent>().notNull(),
  clipsFingerprint: text("clips_fingerprint").notNull(),
  clipCount: integer("clip_count").notNull(),
  model: text("model").notNull(),
  generatedAt: timestamp("generated_at", { withTimezone: true }).notNull().defaultNow(),
}).enableRLS();

/** Raw bytes (gzipped tracking chunks). PGlite hands back a Uint8Array, node-postgres a Buffer. */
const bytea = customType<{ data: Buffer; driverData: Buffer | Uint8Array }>({
  dataType: () => "bytea",
  fromDriver: (value) => Buffer.from(value),
});

/**
 * One tracking result per film (importing again replaces it, labels included). Coach-only: nothing a
 * player sees reads these tables.
 */
export const trackingRuns = pgTable("tracking_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  filmId: uuid("film_id")
    .notNull()
    .unique()
    .references(() => films.id, { onDelete: "cascade" }),
  jobId: text("job_id").notNull(),
  sourceName: text("source_name").notNull(),
  /** youtube_t = file_t + offset. Starts as the job's value; the coach's edits are authoritative. */
  youtubeOffsetSec: doublePrecision("youtube_offset_sec").notNull().default(0),
  width: integer("width").notNull(),
  height: integer("height").notNull(),
  processFps: doublePrecision("process_fps").notNull(),
  durationSec: doublePrecision("duration_sec").notNull(),
  sceneCuts: jsonb("scene_cuts").$type<number[]>().notNull().default([]),
  /** Each track's first and last box, for suggesting who a new track is after a break. */
  tracks: jsonb("tracks").$type<TrackEnds[]>().notNull(),
  /** The worker's header (pipeline settings, stats, and `disc` flights when the job found the disc). */
  header: jsonb("header").$type<Record<string, unknown>>().notNull(),
  /** Disc flights already drafted as clips, so a dismissed draft is not drafted again. */
  draftedFlights: jsonb("drafted_flights").$type<number[]>().notNull().default([]),
  /**
   * Throwers the coach set, flight id -> a track from the flight's candidates, or { playerId } from the roster
   * when the tracker never offered the real thrower. Never set by the worker.
   */
  throwerPicks: jsonb("thrower_picks").$type<Record<string, number | { playerId: string }>>().notNull().default({}),
  /**
   * Receivers the coach set, flight id -> player id, or null for "incomplete" (nobody caught it). Picked from the
   * roster, not from tracks: the tracker's receiver is the box nearest where it lost the disc, often a defender.
   */
  receiverPicks: jsonb("receiver_picks").$type<Record<string, string | null>>().notNull().default({}),
  /**
   * Tracks that are hidden, by track id: marked "Not a player" by the coach (bench, passers-by), or tagged off
   * the field by the tracker (`TrackEnds.offField`) and not restored. Starts as the tracker's tags. Dropped with
   * the run on re-import, except when the same tracking is delivered again (`insertRun`).
   */
  hiddenTracks: jsonb("hidden_tracks").$type<number[]>().notNull().default([]),
  /**
   * Tracks the coach marked as the other team, by track id (games against another team). They stay on the
   * overlay and in the field numbers, on the other side from the named players, but are never offered a name.
   * Moved with the coach's other marks on re-import (`insertRun`).
   */
  opponentTracks: jsonb("opponent_tracks").$type<number[]>().notNull().default([]),
  /**
   * Jersey numbers read on tracks after import (the numbers route), track id -> number -> reads. Read with
   * `tracks` through `withJersey`, replacing a track's own `jersey`. Kept out of `tracks`, which servers cache
   * as never changing. Dropped with the run on re-import: a new result carries its own reads.
   */
  jerseyVotes: jsonb("jersey_votes").$type<Record<string, Record<string, number>>>().notNull().default({}),
  /**
   * Names the coach confirmed in "Check names" (track and player), so the check does not ask about them again.
   * Moved with the coach's other marks on re-import (`insertRun`).
   */
  nameChecks: jsonb("name_checks").$type<{ trackId: number; playerId: string }[]>().notNull().default([]),
  /**
   * Numbers read from `tracks` and `header` for the run's info, kept so reading the info never loads those
   * (megabytes on a long film). Null on runs imported before it existed: filled on first read.
   */
  summary: jsonb("summary").$type<RunSummary>(),
  importedAt: timestamp("imported_at", { withTimezone: true }).notNull().defaultNow(),
}).enableRLS();

/** Frames in fixed windows (10 s from the worker), stored as the worker wrote them: gzipped JSON. */
export const trackingChunks = pgTable(
  "tracking_chunks",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => trackingRuns.id, { onDelete: "cascade" }),
    index: integer("idx").notNull(),
    startT: doublePrecision("start_t").notNull(),
    endT: doublePrecision("end_t").notNull(),
    data: bytea("data").notNull(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.index] })],
).enableRLS();

/**
 * A chunk's field chunk (`src/tracking/field-cache.ts`): each frame's field mapping and each box's code against
 * the lines, worked out once so a field request reads the stretch it shows. `key` says what it was worked out
 * from (the anchors that reach the chunk); a row whose key is not the one asked for is worked out again.
 * Coach-only, and dropped with the run.
 */
export const trackingFieldChunks = pgTable(
  "tracking_field_chunks",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => trackingRuns.id, { onDelete: "cascade" }),
    index: integer("idx").notNull(),
    key: text("key").notNull(),
    maps: bytea("maps").notNull(),
    feet: bytea("feet").notNull(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.index] })],
).enableRLS();

/** What is kept per run for the field routes: facts about its frames, and who is off the field for naming. */
export const trackingFieldRuns = pgTable("tracking_field_runs", {
  runId: uuid("run_id")
    .primaryKey()
    .references(() => trackingRuns.id, { onDelete: "cascade" }),
  /** Read from the run's frames at import, or on first use for runs imported before this table or under other code. */
  timeline: jsonb("timeline").$type<RunTimeline>().notNull(),
  /** What `off_field` was worked out from (`loadOffField`): the anchors, the hidden tracks and the rules. */
  offFieldKey: text("off_field_key"),
  offField: jsonb("off_field").$type<number[]>(),
}).enableRLS();

/** A small picture strip of each track (JPEG, from the worker's chunks), for checking names by eye. */
export const trackingThumbs = pgTable(
  "tracking_thumbs",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => trackingRuns.id, { onDelete: "cascade" }),
    trackId: integer("track_id").notNull(),
    data: bytea("data").notNull(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.trackId] })],
).enableRLS();

/**
 * A track the coach said is not a player, from "Find all": that player is not suggested for that
 * track again.
 */
export const trackRejections = pgTable(
  "track_rejections",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => trackingRuns.id, { onDelete: "cascade" }),
    trackId: integer("track_id").notNull(),
    playerId: uuid("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.trackId, t.playerId] })],
).enableRLS();

/**
 * A tracking result the coach is uploading from the browser, a header and then one chunk per request
 * (a function request body is capped at about 4.5 MB on Vercel). Nothing here touches the film's run
 * until the upload is finished and passes the same checks as any import; a newer upload for the film,
 * or a day's wait, discards it.
 */
export const trackingUploads = pgTable("tracking_uploads", {
  id: uuid("id").primaryKey().defaultRandom(),
  filmId: uuid("film_id")
    .notNull()
    .references(() => films.id, { onDelete: "cascade" }),
  /** The worker's header.json as uploaded (schema-checked when the upload starts). */
  header: jsonb("header").$type<Record<string, unknown>>().notNull(),
  /** Chunk indexes the header lists, so a chunk request is checked without loading the header. */
  chunkIndexes: jsonb("chunk_indexes").$type<number[]>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}).enableRLS();

/** Chunks of an upload as the worker wrote them (gzipped JSON), checked when the upload is finished. */
export const trackingUploadChunks = pgTable(
  "tracking_upload_chunks",
  {
    uploadId: uuid("upload_id")
      .notNull()
      .references(() => trackingUploads.id, { onDelete: "cascade" }),
    index: integer("idx").notNull(),
    data: bytea("data").notNull(),
  },
  (t) => [primaryKey({ columns: [t.uploadId, t.index] })],
).enableRLS();

/** Where a "Track this film" request is (`@/tracking/types`). */
export const trackingRequestStatusEnum = pgEnum("tracking_request_status", TRACKING_REQUEST_STATUSES);

/**
 * The coach's "Track this film" requests, worked by the tracking helper on the coach's PC (README "Player
 * tracking"): the helper claims the oldest queued request, downloads the film from YouTube, tracks it on its
 * GPU and uploads the result through the same staged, checked path as a browser upload. The film's run is
 * replaced only when the result is delivered, so a failed or cancelled request changes nothing.
 * Coach-only: nothing a player sees reads this table.
 */
export const trackingRequests = pgTable(
  "tracking_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    filmId: uuid("film_id")
      .notNull()
      .references(() => films.id, { onDelete: "cascade" }),
    status: trackingRequestStatusEnum("status").notNull().default("queued"),
    /** "track" (Track this film) or "field" (Fill in this film: proposed field anchors). */
    kind: text("kind").$type<TrackingRequestKind>().notNull().default("track"),
    /** The coach ticked "Include throws": the helper tracks the disc too (`disc.enabled`), which adds tracking time. */
    includeThrows: boolean("include_throws").notNull().default(false),
    /** 0 to 1 within the current stage; null when the helper has no number. */
    progress: doublePrecision("progress"),
    /** A short note from the helper, such as "waiting for the graphics card". */
    message: text("message"),
    /** Why a request failed, as the helper reported it. */
    error: text("error"),
    /** Set when a helper claims the request and sent with each of its calls, so a helper that lost the claim (cancelled, or taken over after it went quiet) cannot report on it. */
    claim: uuid("claim"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** The helper's heartbeat: every claim, progress report and uploaded part touches it. */
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("tracking_requests_one_active_per_film")
      .on(t.filmId)
      .where(sql`${t.status} in ('queued', 'downloading', 'tracking', 'uploading')`),
  ],
).enableRLS();

/** When the tracking helper last asked for work (at most one row), so the review screen can say whether it is running. */
export const trackingHelper = pgTable(
  "tracking_helper",
  {
    slot: integer("slot").primaryKey().default(1),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull(),
  },
  (t) => [check("tracking_helper_one_slot", sql`${t.slot} = 1`)],
).enableRLS();

/**
 * Keys the coach makes on the Team page for tracking helpers (README "Track this film"), next to
 * `TRACKER_HELPER_TOKEN`: one per PC or rented machine, removable on its own. Only the SHA-256 of a key is
 * kept; the key itself is shown once.
 */
export const helperKeys = pgTable("helper_keys", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  hash: text("hash").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
}).enableRLS();

/** Who a tracked box is: (film's run, track id, file-time range) to a roster player. */
export const trackLabels = pgTable(
  "track_labels",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => trackingRuns.id, { onDelete: "cascade" }),
    trackId: integer("track_id").notNull(),
    playerId: uuid("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    startT: doublePrecision("start_t").notNull(),
    endT: doublePrecision("end_t").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("track_labels_run_track_idx").on(t.runId, t.trackId)],
).enableRLS();

/**
 * Field anchors: frames where the coach clicked field marks, so tracked players can be placed on the field
 * (`src/tracking/field.ts`). Coach-only, and dropped with the run.
 */
export const fieldAnchors = pgTable(
  "field_anchors",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => trackingRuns.id, { onDelete: "cascade" }),
    /** File time of the frame the marks were clicked on. */
    t: doublePrecision("t").notNull(),
    field: text("field").$type<FieldId>().notNull(),
    points: jsonb("points").$type<AnchorPoint[]>().notNull(),
    /** Soccer pitch anchors: the pitch size used (given by the coach or measured from the clicks). */
    size: jsonb("size").$type<PitchSize>(),
    /** Traced paint lines and curves, and the mapping fitted from them (`src/tracking/field-fit.ts`). */
    traces: jsonb("traces").$type<AnchorTrace[]>(),
    homography: jsonb("homography").$type<Mat3>(),
    /**
     * Proposed by venue matching (`tracker venue-match`, README "Venue matching"): not used for anything
     * until the coach accepts it, which clears the flag.
     */
    proposed: boolean("proposed").notNull().default(false),
    /** How a proposed anchor matched its venue. */
    match: jsonb("match").$type<VenueMatch>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("field_anchors_run_idx").on(t.runId, t.t)],
).enableRLS();

export const accountRoleEnum = pgEnum("account_role", ["coach", "player"]);

/**
 * Sign-in accounts (README "Team login"): a username and a password hash (`src/auth/passwords.ts`).
 * No email is ever sent; a username may look like an email but is only a name.
 *
 * - `role` null: not on the team yet (sees only the waiting page). A team invite makes it a player, the
 *   coach setup code a coach.
 * - A player sees their page once the coach links them to a roster player (`player_id`).
 * - `admin`: a coach who also sees and runs the tracking (naming players on the video, field setup, the
 *   tracker's own panels) and sets who else is an admin. Plain coaches see only the coaching.
 *
 * Coach-only: nothing a player sees reads this table except their own row.
 */
export const accounts = pgTable(
  "accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Stored lowercased (`normalizeUsername`). */
    username: text("username").notNull().unique(),
    passwordHash: text("password_hash").notNull(),
    /** Null until the account joins the team: a player through the coach's invite, a coach with `COACH_SETUP_CODE`. */
    role: accountRoleEnum("role"),
    admin: boolean("admin").notNull().default(false),
    playerId: uuid("player_id")
      .unique()
      .references(() => players.id, { onDelete: "set null" }),
    /** Carried in every session cookie; raising it signs the account out everywhere. */
    sessionVersion: integer("session_version").notNull().default(1),
    /**
     * The account's own email, stored lowercased (`normalizeEmail`), for password reset links. Only the
     * account itself ever sees it. Reset links go only to a confirmed one (`emailVerifiedAt`).
     */
    email: text("email"),
    /** When the account confirmed `email` from the link sent to it; null while unconfirmed. */
    emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("accounts_player_is_player", sql`${t.playerId} is null or ${t.role} = 'player'`),
    check("accounts_admin_is_coach", sql`not ${t.admin} or ${t.role} = 'coach'`),
    check("accounts_email_lowercase", sql`${t.email} = lower(${t.email})`),
    check("accounts_verified_has_email", sql`${t.emailVerifiedAt} is null or ${t.email} is not null`),
    // Unique among confirmed emails only: a typed but unconfirmed address must neither block its real owner
    // nor tell whoever typed it that another account already has it.
    uniqueIndex("accounts_verified_email_idx").on(t.email).where(sql`${t.emailVerifiedAt} is not null`),
  ],
).enableRLS();

/**
 * Emailed password reset links (`src/auth/password-reset.ts`). Only the SHA-256 of each token is kept, so
 * the table alone opens nothing. A link works once, until `expiresAt`.
 */
export const passwordResets = pgTable(
  "password_resets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
  },
  (t) => [index("password_resets_account_idx").on(t.accountId)],
).enableRLS();

/**
 * The team's invite code, at most one (the `slot` is always 1). Creating a new one replaces it, which
 * turns the old link off; deleting the row turns invites off.
 */
export const teamInvite = pgTable(
  "team_invite",
  {
    slot: integer("slot").primaryKey().default(1),
    code: text("code").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("team_invite_one_slot", sql`${t.slot} = 1`)],
).enableRLS();

/**
 * Sign-in throttling (`src/auth/rate-limit.ts`): a counter per key (a username or a client IP, per action)
 * in a fixed window. Rows are short-lived; a stale window is reset on its next hit.
 */
export const authRateLimits = pgTable("auth_rate_limits", {
  key: text("key").primaryKey(),
  count: integer("count").notNull(),
  windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
}).enableRLS();
