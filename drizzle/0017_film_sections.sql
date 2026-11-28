CREATE TABLE "film_sections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"film_id" uuid NOT NULL,
	"start_sec" double precision NOT NULL,
	"end_sec" double precision NOT NULL,
	"kind" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "film_sections" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "film_sections" ADD CONSTRAINT "film_sections_film_id_films_id_fk" FOREIGN KEY ("film_id") REFERENCES "public"."films"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "film_sections_film_idx" ON "film_sections" USING btree ("film_id","start_sec");