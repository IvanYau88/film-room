import { sql } from "drizzle-orm";
import {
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

export const clipTagEnum = pgEnum("clip_tag", ["positive", "negative", "coaching"]);
export const clipStatusEnum = pgEnum("clip_status", ["pending", "accepted"]);
export const clipSourceEnum = pgEnum("clip_source", ["manual", "voice"]);

export const players = pgTable(
  "players",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Stable once created so shared player URLs survive renames.
    slug: text("slug").notNull().unique(),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("players_name_lower_idx").on(sql`lower(${t.name})`)],
).enableRLS();

export const films = pgTable("films", {
  id: uuid("id").primaryKey().defaultRandom(),
  title: text("title").notNull(),
  youtubeId: text("youtube_id").notNull(),
  filmedOn: date("filmed_on", { mode: "string" }).notNull(),
  durationSec: doublePrecision("duration_sec"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}).enableRLS();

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
    note: text("note").notNull().default(""),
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
