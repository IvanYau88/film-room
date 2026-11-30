ALTER TABLE "field_anchors" ADD COLUMN "proposed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "field_anchors" ADD COLUMN "match" jsonb;