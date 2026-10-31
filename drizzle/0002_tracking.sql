CREATE TABLE "track_labels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"track_id" integer NOT NULL,
	"player_id" uuid NOT NULL,
	"start_t" double precision NOT NULL,
	"end_t" double precision NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "track_labels" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "tracking_chunks" (
	"run_id" uuid NOT NULL,
	"idx" integer NOT NULL,
	"start_t" double precision NOT NULL,
	"end_t" double precision NOT NULL,
	"data" "bytea" NOT NULL,
	CONSTRAINT "tracking_chunks_run_id_idx_pk" PRIMARY KEY("run_id","idx")
);
--> statement-breakpoint
ALTER TABLE "tracking_chunks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "tracking_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"film_id" uuid NOT NULL,
	"job_id" text NOT NULL,
	"source_name" text NOT NULL,
	"youtube_offset_sec" double precision DEFAULT 0 NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"process_fps" double precision NOT NULL,
	"duration_sec" double precision NOT NULL,
	"scene_cuts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"tracks" jsonb NOT NULL,
	"header" jsonb NOT NULL,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tracking_runs_film_id_unique" UNIQUE("film_id")
);
--> statement-breakpoint
ALTER TABLE "tracking_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "track_labels" ADD CONSTRAINT "track_labels_run_id_tracking_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."tracking_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "track_labels" ADD CONSTRAINT "track_labels_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tracking_chunks" ADD CONSTRAINT "tracking_chunks_run_id_tracking_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."tracking_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tracking_runs" ADD CONSTRAINT "tracking_runs_film_id_films_id_fk" FOREIGN KEY ("film_id") REFERENCES "public"."films"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "track_labels_run_track_idx" ON "track_labels" USING btree ("run_id","track_id");