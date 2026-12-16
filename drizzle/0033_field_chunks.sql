CREATE TABLE "tracking_field_chunks" (
	"run_id" uuid NOT NULL,
	"idx" integer NOT NULL,
	"key" text NOT NULL,
	"maps" "bytea" NOT NULL,
	"feet" "bytea" NOT NULL,
	CONSTRAINT "tracking_field_chunks_run_id_idx_pk" PRIMARY KEY("run_id","idx")
);
--> statement-breakpoint
ALTER TABLE "tracking_field_chunks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "tracking_field_runs" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"timeline" jsonb NOT NULL,
	"off_field_key" text,
	"off_field" jsonb
);
--> statement-breakpoint
ALTER TABLE "tracking_field_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tracking_field_chunks" ADD CONSTRAINT "tracking_field_chunks_run_id_tracking_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."tracking_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tracking_field_runs" ADD CONSTRAINT "tracking_field_runs_run_id_tracking_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."tracking_runs"("id") ON DELETE cascade ON UPDATE no action;