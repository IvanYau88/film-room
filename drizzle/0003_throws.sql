ALTER TYPE "public"."clip_source" ADD VALUE 'tracking';--> statement-breakpoint
ALTER TABLE "tracking_runs" ADD COLUMN "drafted_flights" jsonb DEFAULT '[]'::jsonb NOT NULL;