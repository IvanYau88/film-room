CREATE TYPE "public"."clip_source" AS ENUM('manual', 'voice');--> statement-breakpoint
CREATE TYPE "public"."clip_status" AS ENUM('pending', 'accepted');--> statement-breakpoint
CREATE TYPE "public"."clip_tag" AS ENUM('positive', 'negative', 'coaching');--> statement-breakpoint
CREATE TABLE "clip_players" (
	"clip_id" uuid NOT NULL,
	"player_id" uuid NOT NULL,
	CONSTRAINT "clip_players_clip_id_player_id_pk" PRIMARY KEY("clip_id","player_id")
);
--> statement-breakpoint
CREATE TABLE "clips" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"film_id" uuid NOT NULL,
	"start_sec" double precision NOT NULL,
	"end_sec" double precision NOT NULL,
	"tag" "clip_tag" NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"status" "clip_status" DEFAULT 'accepted' NOT NULL,
	"source" "clip_source" DEFAULT 'manual' NOT NULL,
	"transcript" text,
	"unresolved" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "films" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"youtube_id" text NOT NULL,
	"filmed_on" date NOT NULL,
	"duration_sec" double precision,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "player_summaries" (
	"player_id" uuid PRIMARY KEY NOT NULL,
	"content" jsonb NOT NULL,
	"clips_fingerprint" text NOT NULL,
	"clip_count" integer NOT NULL,
	"model" text NOT NULL,
	"generated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "players" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "players_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
ALTER TABLE "clip_players" ADD CONSTRAINT "clip_players_clip_id_clips_id_fk" FOREIGN KEY ("clip_id") REFERENCES "public"."clips"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clip_players" ADD CONSTRAINT "clip_players_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clips" ADD CONSTRAINT "clips_film_id_films_id_fk" FOREIGN KEY ("film_id") REFERENCES "public"."films"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_summaries" ADD CONSTRAINT "player_summaries_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "clip_players_player_idx" ON "clip_players" USING btree ("player_id");--> statement-breakpoint
CREATE INDEX "clips_film_start_idx" ON "clips" USING btree ("film_id","start_sec");--> statement-breakpoint
CREATE UNIQUE INDEX "players_name_lower_idx" ON "players" USING btree (lower("name"));