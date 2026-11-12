CREATE TABLE "track_rejections" (
	"run_id" uuid NOT NULL,
	"track_id" integer NOT NULL,
	"player_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "track_rejections_run_id_track_id_player_id_pk" PRIMARY KEY("run_id","track_id","player_id")
);
--> statement-breakpoint
ALTER TABLE "track_rejections" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "tracking_thumbs" (
	"run_id" uuid NOT NULL,
	"track_id" integer NOT NULL,
	"data" "bytea" NOT NULL,
	CONSTRAINT "tracking_thumbs_run_id_track_id_pk" PRIMARY KEY("run_id","track_id")
);
--> statement-breakpoint
ALTER TABLE "tracking_thumbs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "track_rejections" ADD CONSTRAINT "track_rejections_run_id_tracking_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."tracking_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "track_rejections" ADD CONSTRAINT "track_rejections_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tracking_thumbs" ADD CONSTRAINT "tracking_thumbs_run_id_tracking_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."tracking_runs"("id") ON DELETE cascade ON UPDATE no action;