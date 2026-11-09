CREATE TYPE "public"."stroke_tool" AS ENUM('pen', 'highlighter');--> statement-breakpoint
CREATE TABLE "clip_strokes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"clip_id" uuid NOT NULL,
	"tool" "stroke_tool" NOT NULL,
	"color" text NOT NULL,
	"at_sec" double precision NOT NULL,
	"frozen" boolean NOT NULL,
	"points" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "clip_strokes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "clip_strokes" ADD CONSTRAINT "clip_strokes_clip_id_clips_id_fk" FOREIGN KEY ("clip_id") REFERENCES "public"."clips"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "clip_strokes_clip_idx" ON "clip_strokes" USING btree ("clip_id","created_at");