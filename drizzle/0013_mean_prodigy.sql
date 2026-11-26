CREATE TABLE "field_anchors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"t" double precision NOT NULL,
	"field" text NOT NULL,
	"points" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "field_anchors" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "field_anchors" ADD CONSTRAINT "field_anchors_run_id_tracking_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."tracking_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "field_anchors_run_idx" ON "field_anchors" USING btree ("run_id","t");