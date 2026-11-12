CREATE TYPE "public"."tracking_request_status" AS ENUM('queued', 'downloading', 'tracking', 'uploading', 'ready', 'failed', 'cancelled');--> statement-breakpoint
CREATE TABLE "tracking_helper" (
	"slot" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "tracking_helper_one_slot" CHECK ("tracking_helper"."slot" = 1)
);
--> statement-breakpoint
ALTER TABLE "tracking_helper" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "tracking_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"film_id" uuid NOT NULL,
	"status" "tracking_request_status" DEFAULT 'queued' NOT NULL,
	"progress" double precision,
	"message" text,
	"error" text,
	"claim" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "tracking_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tracking_requests" ADD CONSTRAINT "tracking_requests_film_id_films_id_fk" FOREIGN KEY ("film_id") REFERENCES "public"."films"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "tracking_requests_one_active_per_film" ON "tracking_requests" USING btree ("film_id") WHERE "tracking_requests"."status" in ('queued', 'downloading', 'tracking', 'uploading');