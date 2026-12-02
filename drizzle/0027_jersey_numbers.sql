ALTER TABLE "players" ADD COLUMN "number" text;--> statement-breakpoint
ALTER TABLE "tracking_runs" ADD COLUMN "jersey_votes" jsonb DEFAULT '{}'::jsonb NOT NULL;