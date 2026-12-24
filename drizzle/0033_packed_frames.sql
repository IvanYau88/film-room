ALTER TABLE "tracking_chunks" ADD COLUMN "motion" "bytea";--> statement-breakpoint
ALTER TABLE "tracking_chunks" ADD COLUMN "boxes" "bytea";--> statement-breakpoint
ALTER TABLE "tracking_runs" ADD COLUMN "off_field_key" text;--> statement-breakpoint
ALTER TABLE "tracking_runs" ADD COLUMN "off_field" jsonb;