CREATE TABLE "film_stat_logs" (
	"film_id" uuid PRIMARY KEY NOT NULL,
	"game" jsonb NOT NULL,
	"team" text DEFAULT '' NOT NULL,
	"names" jsonb NOT NULL,
	"spans" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "film_stat_logs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "film_stat_logs" ADD CONSTRAINT "film_stat_logs_film_id_films_id_fk" FOREIGN KEY ("film_id") REFERENCES "public"."films"("id") ON DELETE cascade ON UPDATE no action;