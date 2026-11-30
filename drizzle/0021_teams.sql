DROP INDEX "players_name_lower_idx";--> statement-breakpoint
ALTER TABLE "films" ADD COLUMN "teams" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "players" ADD COLUMN "team" text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "players_team_name_lower_idx" ON "players" USING btree ("team",lower("name"));