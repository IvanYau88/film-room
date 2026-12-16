CREATE TABLE "film_analytics" (
	"film_id" uuid PRIMARY KEY NOT NULL,
	"revision" integer NOT NULL,
	"review" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "film_analytics" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "film_analytics" ADD CONSTRAINT "film_analytics_film_id_films_id_fk" FOREIGN KEY ("film_id") REFERENCES "public"."films"("id") ON DELETE cascade ON UPDATE no action;